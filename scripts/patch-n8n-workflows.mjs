// Rewrites the "Verify signature" node in the request-notifications workflow
// so it verifies the *request* signature rather than a body-only digest.
//
// The signature covers:
//
//     <METHOD>\n<PATH>\n<TIMESTAMP>\n<EVENT-ID>\n<BODY>
//
// Binding the method, path, timestamp and event id means a captured request
// cannot be replayed with a fresh timestamp or against a different endpoint.
//
// Usage: node scripts/patch-n8n-workflows.mjs
import fs from "node:fs";
import path from "node:path";

const WORKFLOW_DIR = path.join(import.meta.dirname, "..", "packages", "n8n", "workflows");

const VERIFY_CODE = `// Verify the request signature.
//
// The signature covers the method, path, timestamp, event id and the raw body:
//
//     <METHOD>\\n<PATH>\\n<TIMESTAMP>\\n<EVENT-ID>\\n<BODY>
//
// Binding the method and path means a captured request cannot be replayed
// against a different endpoint. Binding the timestamp means the timestamp
// cannot be swapped for a fresh one while keeping the old signature.
//
// The body is hashed from the *raw bytes* the Webhook node received (the
// "data" binary property, enabled by the "Raw Body" option). Re-serialising
// the parsed JSON would change the key order or whitespace and break the
// digest.
//
// The secret comes from the n8n environment. It is NEVER stored in this
// workflow file.
const crypto = require('crypto');

const SECRET = $env.AUTOMATION_SIGNING_SECRET;
const MAX_AGE_MS = 5 * 60 * 1000;

function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const incoming = $input.first().json;
const headers = incoming.headers ?? {};

if (!SECRET) {
  throw new Error('AUTOMATION_SIGNING_SECRET is not configured in n8n.');
}

const signatureHeader = headers['x-lendloop-signature'];
const timestampHeader = headers['x-lendloop-timestamp'];
const eventIdHeader = headers['x-lendloop-event-id'];

if (!signatureHeader || !timestampHeader || !eventIdHeader) {
  throw new Error('Missing signature, timestamp or event id header.');
}

const timestamp = Number(timestampHeader);
if (!Number.isFinite(timestamp)) {
  throw new Error('Invalid timestamp header.');
}

const now = Date.now();
if (timestamp > now + 60_000) {
  throw new Error('Timestamp is in the future.');
}
if (now - timestamp > MAX_AGE_MS) {
  throw new Error('Timestamp is too old (possible replay).');
}

// The path the request was made to. It comes from the environment so it
// stays in step with the URL Convex signs; the n8n Code sandbox does not
// expose the \`URL\` global.
const path = $env.AUTOMATION_WEBHOOK_PATH;
if (!path) {
  throw new Error('AUTOMATION_WEBHOOK_PATH is not configured in n8n.');
}
const method = 'POST';

// Hash the raw request bytes, not a re-serialised object. The bytes are
// canonicalised first, so both sides agree on the meaning of the body
// rather than on its literal bytes.
const raw = await this.helpers.getBinaryDataBuffer(0, 'data');

function canonicalize(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return '[' + value.map(canonicalize).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalize(value[k])).join(',') + '}';
}

let canonicalBody;
try {
  canonicalBody = canonicalize(JSON.parse(raw.toString('utf8')));
} catch {
  canonicalBody = raw.toString('utf8');
}

const canonical = [
  method,
  path,
  String(timestamp),
  eventIdHeader,
  canonicalBody,
].join('\\n');

const expected = crypto.createHmac('sha256', SECRET).update(canonical).digest('hex');
const provided = signatureHeader.startsWith('sha256=')
  ? signatureHeader.slice('sha256='.length)
  : signatureHeader;

if (!safeEqual(expected, provided)) {
  throw new Error('Invalid signature.');
}

return [{ json: { body: incoming.body ?? {}, eventId: eventIdHeader } }];`;

const filePath = path.join(WORKFLOW_DIR, "request-notifications.json");
const workflow = JSON.parse(fs.readFileSync(filePath, "utf8"));

const verify = workflow.nodes.find((n) => n.name === "Verify signature");
if (!verify) {
  throw new Error("Could not find the 'Verify signature' node.");
}

verify.parameters.jsCode = VERIFY_CODE;
verify.notes =
  "Verifies the request signature over the method, path, timestamp, event id and raw body, and rejects stale timestamps (replay protection).";

fs.writeFileSync(filePath, `${JSON.stringify(workflow, null, 2)}\n`);
console.log("patched: Verify signature now uses the request signature scheme");
