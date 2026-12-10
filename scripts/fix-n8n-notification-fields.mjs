// Adds `loanId` and `requestId` to the notification payload built by the
// request-notifications workflow.
//
// The "Build notification" node selects the fields that flow into the
// write-back. Without `loanId`, an activity recorded for a `request.approved`
// event cannot be linked to the loan it belongs to, so the loan detail page
// would show no activity.
//
// Usage: node scripts/fix-n8n-notification-fields.cjs
import fs from "node:fs";
import path from "node:path";

const WORKFLOW_DIR = path.join(import.meta.dirname, "..", "packages", "n8n", "workflows");

const filePath = path.join(WORKFLOW_DIR, "request-notifications.json");
const workflow = JSON.parse(fs.readFileSync(filePath, "utf8"));

const build = workflow.nodes.find((n) => n.name === "Build notification");
if (!build) {
  throw new Error("Could not find the 'Build notification' node.");
}

build.parameters.jsCode = `// Build the minimal notification payload.
//
// Only the recipient id and a short human-readable line are sent. The
// recipient's email address is resolved later, server-side, so it never
// travels through the automation layer.
//
// The request and loan ids are carried through so the activity written back
// to Convex can be linked to the entities it belongs to.
const { body, idempotencyKey } = $json;

const MESSAGES = {
  'request.created': (b) =>
    \`New request for "\${b.toolName ?? 'your tool'}".\`,
  'request.approved': (b) =>
    \`Your request for "\${b.toolName ?? 'the tool'}" was approved.\`,
  'request.declined': (b) =>
    \`Your request for "\${b.toolName ?? 'the tool'}" was declined.\`,
  'request.cancelled': (b) =>
    \`The request for "\${b.toolName ?? 'the tool'}" was cancelled.\`,
  'request.returned': (b) =>
    \`The tool "\${b.toolName ?? 'the tool'}" has been returned.\`,
};

const message = MESSAGES[body.type](body);

return [
  {
    json: {
      type: body.type,
      recipientId: body.recipientId,
      eventId: body.eventId,
      message,
      idempotencyKey,
      requestId: body.requestId,
      loanId: body.loanId,
    },
  },
];`;

fs.writeFileSync(filePath, `${JSON.stringify(workflow, null, 2)}\n`);
console.log("patched: Build notification now carries requestId and loanId");
