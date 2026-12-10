// Rewrites the n8n workflow files so the HTTP Request nodes send a JSON
// *object* rather than a pre-stringified JSON string.
//
// With `specifyBody: "json"` n8n expects the expression to evaluate to an
// object. Passing `JSON.stringify({...})` makes n8n encode that string a
// second time, so the server receives `"{\"type\":\"...\"}"` instead of
// `{ "type": "..." }` — and a strict payload validator rejects it.
//
// Usage: node scripts/fix-n8n-json-body.cjs
import fs from "node:fs";
import path from "node:path";

const WORKFLOW_DIR = path.join(import.meta.dirname, "..", "packages", "n8n", "workflows");

/**
 * Turns `={{ JSON.stringify({ ... }) }}` into `={{ { ... } }}`.
 *
 * The inner expression is preserved verbatim; only the `JSON.stringify(...)`
 * wrapper is removed.
 */
function unwrapStringify(expression) {
  if (typeof expression !== "string") return expression;

  const match = expression.match(/^=\{\{\s*JSON\.stringify\(([\s\S]*)\)\s*\}\}$/);
  if (!match) return expression;

  return `={{ ${match[1]} }}`;
}

for (const fileName of fs.readdirSync(WORKFLOW_DIR)) {
  if (!fileName.endsWith(".json")) continue;

  const filePath = path.join(WORKFLOW_DIR, fileName);
  const workflow = JSON.parse(fs.readFileSync(filePath, "utf8"));
  let changed = false;

  for (const node of workflow.nodes) {
    if (node.type !== "n8n-nodes-base.httpRequest") continue;
    if (node.parameters?.jsonBody === undefined) continue;

    const next = unwrapStringify(node.parameters.jsonBody);
    if (next !== node.parameters.jsonBody) {
      node.parameters.jsonBody = next;
      changed = true;
      console.log(`${fileName}: ${node.name}`);
    }
  }

  if (changed) {
    fs.writeFileSync(filePath, `${JSON.stringify(workflow, null, 2)}\n`);
  }
}
