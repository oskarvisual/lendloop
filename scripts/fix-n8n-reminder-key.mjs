// Updates the overdue-reminders workflow so n8n uses the idempotency key
// that Convex computed, instead of deriving its own.
//
// Convex owns the loan timezone, so it is the only component that can build a
// correct `<loanId>:reminder:<YYYY-MM-DD>` key. Deriving the day in n8n (in
// UTC) could disagree with Convex's local day and produce a second
// reminder row for the same calendar day.
//
// Usage: node scripts/fix-n8n-reminder-key.mjs
import fs from "node:fs";
import path from "node:path";

const WORKFLOW_DIR = path.join(import.meta.dirname, "..", "packages", "n8n", "workflows");

const filePath = path.join(WORKFLOW_DIR, "overdue-reminders.json");
const workflow = JSON.parse(fs.readFileSync(filePath, "utf8"));

const build = workflow.nodes.find((n) => n.name === "Build reminder");
if (!build) {
  throw new Error("Could not find the 'Build reminder' node.");
}

build.parameters.jsCode = `// Build the reminder for one overdue loan.
//
// The fetch node emits one item per loan, so each item is already a single
// loan and keeps its own data through the rest of the workflow.
//
// The idempotency key comes from Convex: it owns the loan timezone, so it is
// the only component that can compute the correct local calendar day. Deriving
// the day here (in UTC) could disagree with Convex and produce a second
// reminder row for the same calendar day.
//
// Convex stores one activity row per key, so running the workflow twice in one
// day can never produce two reminders for the same loan.
const loan = $json;

// One execution per loan, so this node returns a single item. Returning an
// array here would be rejected in "run once for each item" mode.
return {
  json: {
    loanId: loan.loanId,
    borrowerId: loan.borrowerId,
    dueDate: loan.dueDate,
    toolName: loan.toolName,
    idempotencyKey: loan.idempotencyKey,
    eventId: \`reminder:\${loan.loanId}:\${loan.idempotencyKey.split(':').pop()}\`,
    message: \`Reminder: "\${loan.toolName ?? 'the item'}" is overdue.\`,
  },
};`;

// One execution per loan, so each loan keeps its own data.
build.parameters.mode = "runOnceForEachItem";

fs.writeFileSync(filePath, `${JSON.stringify(workflow, null, 2)}\n`);
console.log("patched: overdue reminders now use Convex's idempotency key");
