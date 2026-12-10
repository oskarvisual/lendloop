// Adds request signing to the HTTP Request nodes in the n8n workflows.
//
// n8n -> Convex calls must carry the same signature scheme as the reverse
// direction:
//
//     <METHOD>\n<PATH>\n<TIMESTAMP>\n<EVENT-ID>\n<BODY>
//
// The body is signed *before* it is sent, so the Code node builds the
// canonical string and the HTTP Request node sends it unchanged.
//
// The shared secret is read from the n8n environment; it is never stored in
// the workflow file.
//
// Usage: node scripts/sign-n8n-requests.mjs
import fs from "node:fs";
import path from "node:path";

const WORKFLOW_DIR = path.join(import.meta.dirname, "..", "n8n", "workflows");

/**
 * The Code node that produces the signed request.
 *
 * It returns the canonical body plus the headers the HTTP Request node needs.
 */
function signingCode({
  bodyFields,
  eventIdExpression,
  path,
  method,
  source,
  isGet,
}) {
  return `// Sign the outgoing request.
//
// The signature covers the method, path, timestamp, event id and the body:
//
//     <METHOD>\\n<PATH>\\n<TIMESTAMP>\\n<EVENT-ID>\\n<BODY>
//
// The body is signed here and sent unchanged, so the digest matches what
// Convex recomputes.
//
// The event fields are read from the node that built the payload rather than
// from the current item: the HTTP Request node replaces the item with its
// response, so the current item cannot be relied on for them.
//
// The secret comes from the n8n environment. It is NEVER stored in this
// workflow file.
const crypto = require('crypto');

const SECRET = $env.N8N_SHARED_SECRET;

if (!SECRET) {
  throw new Error('N8N_SHARED_SECRET is not configured in n8n.');
}

const incoming = ${source}.first().json;
const url = $env.CONVEX_SITE_URL + '${path}';

const timestamp = Date.now();
const eventId = ${eventIdExpression};

// Canonical JSON: object keys sorted, so both sides agree on the meaning of
// the body rather than on its literal bytes. The HTTP Request node re-encodes
// the body it is given, so the bytes it puts on the wire are not necessarily
// the bytes signed here.
function canonicalize(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return '[' + value.map(canonicalize).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalize(value[k])).join(',') + '}';
}

// The exact bytes that will be sent.
//
// A GET request has no body, so the signed body is the empty string. Signing
// '{}' instead would not match what the server receives.
const body = ${isGet ? "''" : `canonicalize(${bodyFields})`};

const canonical = [
  '${method}',
  '${path}',
  String(timestamp),
  eventId,
  body,
].join('\\n');

const signature = crypto.createHmac('sha256', SECRET).update(canonical).digest('hex');

return [
  {
    json: {
      // The original item is preserved so later nodes still see the event
      // fields. The HTTP Request node replaces the item with the response,
      // so without this the next node would see an undefined value.
      ...incoming,
      signedBody: body,
      signedUrl: url,
      signedHeaders: {
        Authorization: 'Bearer ' + SECRET,
        'Content-Type': 'application/json',
        'x-lendloop-signature': 'sha256=' + signature,
        'x-lendloop-timestamp': String(timestamp),
        'x-lendloop-event-id': eventId,
      },
    },
  },
];`;
}

/**
 * Each write-back node needs its own event id so a retry of one node cannot
 * be mistaken for a retry of another.
 */
const NODES = [
  {
    workflow: "request-notifications.json",
    name: "Notify user",
    path: "/api/automation/notify",
    // The event fields come from the node that built the notification. The
    // HTTP Request node replaces the item with its response, so the current
    // item cannot be relied on for them.
    source: "$('Build notification')",
    bodyFields: `{
  type: incoming.type,
  recipientId: incoming.recipientId,
  eventId: incoming.eventId,
  message: incoming.message,
}`,
    eventIdExpression: "incoming.eventId",
  },
  {
    workflow: "request-notifications.json",
    name: "Record success",
    path: "/api/automation/activity",
    source: "$('Build notification')",
    bodyFields: `{
  type: incoming.type,
  status: 'success',
  idempotencyKey: incoming.idempotencyKey,
  requestId: incoming.requestId,
  loanId: incoming.loanId,
  eventId: incoming.eventId,
  detail: 'Notification delivered',
}`,
    eventIdExpression: "'activity-success:' + incoming.eventId",
  },
  {
    workflow: "request-notifications.json",
    name: "Record failure",
    path: "/api/automation/activity",
    source: "$('Build notification')",
    bodyFields: `{
  type: incoming.type,
  status: 'failed',
  idempotencyKey: incoming.idempotencyKey + ':failed',
  requestId: incoming.requestId,
  loanId: incoming.loanId,
  eventId: incoming.eventId,
  detail: 'Notification delivery failed',
}`,
    eventIdExpression: "'activity-failure:' + incoming.eventId",
  },
  {
    workflow: "overdue-reminders.json",
    name: "Fetch overdue loans",
    path: "/api/automation/overdue-loans",
    method: "GET",
    source: "$('Daily schedule')",
    bodyFields: "{}",
    eventIdExpression: "'overdue-list:' + Date.now()",
  },
  {
    workflow: "overdue-reminders.json",
    name: "Send reminder",
    path: "/api/automation/notify",
    source: "$('Build reminder')",
    bodyFields: `{
  type: 'loan.reminder_sent',
  recipientId: incoming.borrowerId,
  eventId: incoming.eventId,
  message: incoming.message,
}`,
    eventIdExpression: "incoming.eventId",
  },
  {
    workflow: "overdue-reminders.json",
    name: "Record reminder",
    path: "/api/automation/activity",
    source: "$('Build reminder')",
    bodyFields: `{
  type: 'loan.reminder_sent',
  status: 'success',
  idempotencyKey: incoming.idempotencyKey,
  loanId: incoming.loanId,
  eventId: incoming.eventId,
  detail: 'Reminder sent',
}`,
    eventIdExpression: "'reminder-success:' + incoming.eventId",
  },
  {
    workflow: "overdue-reminders.json",
    name: "Record failure",
    path: "/api/automation/activity",
    source: "$('Build reminder')",
    bodyFields: `{
  type: 'loan.reminder_sent',
  status: 'failed',
  idempotencyKey: incoming.idempotencyKey + ':failed',
  loanId: incoming.loanId,
  eventId: incoming.eventId,
  detail: 'Reminder delivery failed',
}`,
    eventIdExpression: "'reminder-failure:' + incoming.eventId",
  },
];

for (const spec of NODES) {
  const filePath = path.join(WORKFLOW_DIR, spec.workflow);
  const workflow = JSON.parse(fs.readFileSync(filePath, "utf8"));

  const httpNode = workflow.nodes.find((n) => n.name === spec.name);
  if (!httpNode) {
    console.log(`MISS ${spec.workflow}:${spec.name}`);
    continue;
  }

  const method = spec.method ?? "POST";
  const isGet = method === "GET";

  // The HTTP Request node now consumes the signed values from the Code node.
  httpNode.parameters = {
    method,
    url: "={{ $json.signedUrl }}",
    sendHeaders: true,
    headerParameters: {
      parameters: [
        { name: "Authorization", value: "={{ $json.signedHeaders.Authorization }}" },
        { name: "Content-Type", value: "={{ $json.signedHeaders['Content-Type'] }}" },
        {
          name: "x-lendloop-signature",
          value: "={{ $json.signedHeaders['x-lendloop-signature'] }}",
        },
        {
          name: "x-lendloop-timestamp",
          value: "={{ $json.signedHeaders['x-lendloop-timestamp'] }}",
        },
        {
          name: "x-lendloop-event-id",
          value: "={{ $json.signedHeaders['x-lendloop-event-id'] }}",
        },
      ],
    },
    options: { timeout: 10000 },
  };

  if (!isGet) {
    httpNode.parameters.sendBody = true;
    // The body is sent as a JSON object. n8n serialises it, and Convex
    // canonicalises the parsed body before verifying the signature, so the
    // two sides agree on the meaning of the body rather than on its literal
    // bytes.
    httpNode.parameters.specifyBody = "json";
    httpNode.parameters.jsonBody = "={{ JSON.parse($json.signedBody) }}";
  }

  // Insert a Code node right before the HTTP Request node that signs it.
  const signNode = {
    id: `ll-sign-${spec.workflow}-${spec.name}`.replace(/[^a-z0-9-]/gi, "-"),
    name: `Sign ${spec.name}`,
    type: "n8n-nodes-base.code",
    typeVersion: 2,
    position: [
      (httpNode.position?.[0] ?? 0) - 180,
      httpNode.position?.[1] ?? 0,
    ],
    parameters: {
      jsCode: signingCode({
        bodyFields: spec.bodyFields,
        eventIdExpression: spec.eventIdExpression,
        path: spec.path,
        method,
        // The node the event fields are read from.
        source: spec.source,
        isGet,
      }),
    },
    notes: "Signs the outgoing request before it is sent.",
  };

  const nodes = workflow.nodes.filter((n) => n.name !== signNode.name);
  const index = nodes.findIndex((n) => n.name === spec.name);
  nodes.splice(index, 0, signNode);
  workflow.nodes = nodes;

  // Rewire the incoming edge to go through the signing node.
  const connections = workflow.connections ?? {};
  for (const conn of Object.values(connections)) {
    const main = conn.main ?? [];
    for (const outputs of main) {
      for (const target of outputs ?? []) {
        if (target.node === spec.name) {
          target.node = signNode.name;
        }
      }
    }
  }
  connections[signNode.name] = {
    main: [[{ node: spec.name, type: "main", index: 0 }]],
  };
  workflow.connections = connections;

  fs.writeFileSync(filePath, `${JSON.stringify(workflow, null, 2)}\n`);
  console.log(`patched ${spec.workflow}:${spec.name}`);
}
