// Replaces the "sign" + "HTTP Request" node pairs with a single Code node
// that signs the request and sends it.
//
// Why one node: n8n's HTTP Request node replaces the item with its response.
// A downstream node therefore loses the fields it needs, and reading them
// back with $('Some node').first() always picks the *first* item — so a batch
// of loans would all get the first loan's reminder.
//
// Keeping the sign and the send in one Code node leaves the item untouched,
// so every item in the batch carries its own data all the way through.
//
// Usage: node scripts/sign-n8n-requests.mjs
import fs from "node:fs";
import path from "node:path";

const WORKFLOW_DIR = path.join(import.meta.dirname, "..", "packages", "n8n", "workflows");

/**
 * The Code node that signs and sends one request.
 *
 * `bodyFields` is the JSON body, `eventIdExpression` produces the event id
 * for this item, and `source` is unused: the current item is the source.
 */
function sendCode({
  bodyFields,
  eventIdExpression,
  path,
  method,
  isGet,
  expandLoans,
}) {
  // The fetch node emits one item per loan, so each loan becomes its own
  // iteration through the batch and keeps its own data. Every other node
  // attaches the response to the item without replacing it.
  const returnBlock = expandLoans
    ? `// One item per loan.\nconst parsed = typeof raw === 'string'\n  ? JSON.parse(raw)\n  : (raw ?? {});\nconst loans = parsed.loans ?? [];\n\nreturn loans.map((loan) => ({\n  json: {\n    ...loan,\n    httpStatus: statusCode,\n    httpOk: statusCode >= 200 && statusCode < 300,\n  },\n}));`
    : `// The response is attached to the item without replacing it, so the\n// fields the next node needs are still there.\n//\n// This node runs once per item, so it returns a single item.\nreturn {\n  json: {\n    ...incoming,\n    httpStatus: statusCode,\n    httpBody: typeof raw === 'string' ? raw : JSON.stringify(raw ?? null),\n    httpOk: statusCode >= 200 && statusCode < 300,\n  },\n};`;

  return `// Sign the request and send it.
//
// The signature covers the method, path, timestamp, event id and the body:
//
//     <METHOD>\\n<PATH>\\n<TIMESTAMP>\\n<EVENT-ID>\\n<BODY>
//
// Signing and sending happen in one node on purpose. n8n's HTTP Request node
// replaces the item with its response, so a downstream node would lose the
// fields it needs; reading them back from a named node would always pick
// the first item, and a batch of loans would all get the first loan's
// reminder. Here the item is left untouched, so each loan carries its own
// data all the way through.
//
// The body is canonicalised before it is signed, so both sides agree on the
// meaning of the body rather than on its literal bytes.
//
// The secret comes from the n8n environment. It is NEVER stored in this
// workflow file.
const crypto = require('crypto');

const SECRET = $env.N8N_SHARED_SECRET;

if (!SECRET) {
  throw new Error('N8N_SHARED_SECRET is not configured in n8n.');
}

// The current item. Every field below comes from this item, so each loan in
// a batch is handled with its own data.
//
// In "run once for all items" mode $json is the first input item, which is
// what the fetch node wants; in "run once for each item" mode $json is the
// item being processed.
const incoming = $json;
const url = $env.CONVEX_SITE_URL + '${path}';

const timestamp = Date.now();
const eventId = ${eventIdExpression};

function canonicalize(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return '[' + value.map(canonicalize).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalize(value[k])).join(',') + '}';
}

// A GET request has no body, so the signed body is the empty string.
const body = ${isGet ? "''" : `canonicalize(${bodyFields})`};

const canonical = [
  '${method}',
  '${path}',
  String(timestamp),
  eventId,
  body,
].join('\\n');

const signature = crypto.createHmac('sha256', SECRET).update(canonical).digest('hex');

const response = await this.helpers.httpRequest({
  method: '${method}',
  url,
  body,
  options: {
    response: {
      response: {
        neverError: true,
      },
    },
    timeout: 10000,
  },
  headers: {
    Authorization: 'Bearer ' + SECRET,
    'Content-Type': 'application/json',
    'x-lendloop-signature': 'sha256=' + signature,
    'x-lendloop-timestamp': String(timestamp),
    'x-lendloop-event-id': eventId,
  },
});

// The helper returns either the parsed body or a full response object,
// depending on the options. Normalise both into the same shape.
const raw = response && response.body !== undefined ? response.body : response;
const statusCode =
  response && response.statusCode !== undefined ? response.statusCode : 200;

${returnBlock}
`;
}

/**
 * Each operation needs its own event id so a retry of one operation cannot
 * be mistaken for a retry of another.
 */
const NODES = [
  {
    workflow: "request-notifications.json",
    name: "Notify user",
    path: "/api/automation/notify",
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
    bodyFields: "{}",
    eventIdExpression: "'overdue-list:' + timestamp",
    expandLoans: true,
  },
  {
    workflow: "overdue-reminders.json",
    name: "Send reminder",
    path: "/api/automation/notify",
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

  // The HTTP Request node becomes a Code node that signs and sends.
  httpNode.type = "n8n-nodes-base.code";
  httpNode.typeVersion = 2;
  httpNode.parameters = {
    // The fetch node runs once for the whole list and expands it into one
    // item per loan. Every other node runs once per item, so each loan is
    // signed and sent on its own, with its own event id. In "run once for all
    // items" mode those nodes would run once for the whole batch and only
    // the first item would be used.
    mode: spec.expandLoans ? "runOnceForAllItems" : "runOnceForEachItem",
    jsCode: sendCode({
      bodyFields: spec.bodyFields,
      eventIdExpression: spec.eventIdExpression,
      path: spec.path,
      method,
      isGet,
      expandLoans: spec.expandLoans ?? false,
    }),
  };
  httpNode.notes =
    "Signs the request and sends it in one step, so the item keeps its fields.";

  // The separate "Sign X" node is no longer needed: the send node signs.
  const signNodeName = `Sign ${spec.name}`;
  workflow.nodes = workflow.nodes.filter((n) => n.name !== signNodeName);

  // Rewire: anything that pointed at the sign node now points at the send
  // node, and the sign node's outgoing edge is dropped.
  const connections = workflow.connections ?? {};
  for (const conn of Object.values(connections)) {
    for (const outputs of conn.main ?? []) {
      for (const target of outputs ?? []) {
        if (target.node === signNodeName) {
          target.node = spec.name;
        }
      }
    }
  }
  delete connections[signNodeName];
  workflow.connections = connections;

  // The fetch node now emits one item per loan, so the batch split is
  // redundant: each loan is already its own item and flows straight
  // through the rest of the workflow.
  if (spec.expandLoans) {
    workflow.nodes = workflow.nodes.filter((n) => n.name !== "Split loans");
    delete connections["Split loans"];

    // Whatever fed the split now feeds the node that followed it.
    for (const conn of Object.values(connections)) {
      for (const outputs of conn.main ?? []) {
        for (const target of outputs ?? []) {
          if (target.node === "Split loans") {
            target.node = "Build reminder";
          }
        }
      }
    }
  }

  fs.writeFileSync(filePath, `${JSON.stringify(workflow, null, 2)}\n`);
  console.log(`patched ${spec.workflow}:${spec.name}`);
}
