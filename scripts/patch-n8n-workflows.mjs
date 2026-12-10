// Regenerates the n8n workflow files with the raw-body signature check.
//
// The HMAC must be computed over the exact bytes Convex put on the wire.
// n8n parses the JSON body into an object; re-serialising it would change
// key order or whitespace and produce a different digest. So the Webhook node
// is configured with "Raw Body": true, which exposes the original bytes as
// the binary property `data`. We hash those bytes with `this.helpers`.
import fs from "node:fs";
import path from "node:path";

const WORKFLOW_DIR = path.join(__dirname, "..", "n8n", "workflows");

const VERIFY_CODE = `// Verify the HMAC-SHA256 signature and the timestamp window.
//
// Convex signs the exact bytes it sends. n8n parses the JSON body into an
// object, so re-serialising it would change the key order and break the
// digest. The Webhook node therefore has "Raw Body" enabled, which exposes
// the original bytes as the binary property "data"; we hash those bytes.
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

if (!signatureHeader || !timestampHeader) {
  throw new Error('Missing signature or timestamp header.');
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

// Hash the raw request bytes, not a re-serialised object.
const raw = await this.helpers.getBinaryDataBuffer(0, 'data');
const expected = crypto.createHmac('sha256', SECRET).update(raw).digest('hex');
const provided = signatureHeader.startsWith('sha256=')
  ? signatureHeader.slice('sha256='.length)
  : signatureHeader;

if (!safeEqual(expected, provided)) {
  throw new Error('Invalid signature.');
}

return [{ json: { body: incoming.body ?? {} } }];`;

function patchWorkflow(fileName) {
  const filePath = path.join(WORKFLOW_DIR, fileName);
  const workflow = JSON.parse(fs.readFileSync(filePath, "utf8"));

  for (const node of workflow.nodes) {
    if (node.name === "Verify signature") {
      node.parameters.jsCode = VERIFY_CODE;
      node.notes =
        "Verifies the HMAC signature over the raw request bytes and rejects stale timestamps (replay protection).";
    }
    if (node.name === "Webhook") {
      node.parameters.options = { rawBody: true };
      node.notes =
        "Receives signed automation events from Convex. Convex signs the raw body bytes with HMAC-SHA256 and sends x-lendloop-signature / x-lendloop-timestamp headers. Raw Body is enabled so the exact signed bytes stay available for verification.";
    }
  }

  fs.writeFileSync(filePath, `${JSON.stringify(workflow, null, 2)}\n`);
  console.log(`patched ${fileName}`);
}

patchWorkflow("request-notifications.json");
