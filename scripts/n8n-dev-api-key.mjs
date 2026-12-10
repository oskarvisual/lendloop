// Creates an n8n API key for the local development instance.
//
// n8n API keys are JWTs signed with a secret derived from the instance
// encryption key. This script runs *inside* the n8n container so it reads
// and writes the live database directly — copying the database out and back
// loses the SQLite WAL and leaves n8n unable to write.
//
// Usage:
//   docker exec lendloop-n8n node /scripts/n8n-dev-api-key.cjs
// or, from the host:
//   node scripts/n8n-dev-api-key.cjs            (uses `docker exec`)
//   node scripts/n8n-dev-api-key.cjs --print    (only print the key)
import crypto from "node:crypto";
import fs from "node:fs";
import { execFileSync } from "node:child_process";

const CONTAINER = process.env.N8N_CONTAINER ?? "lendloop-n8n";
const DB_PATH = "/home/node/.n8n/database.sqlite";
const CONFIG_PATH = "/home/node/.n8n/config";

// The script runs inside the container when invoked there, and otherwise
// delegates to the container so the live database is always the one used.
const inContainer =
  fs.existsSync(DB_PATH) && fs.existsSync(CONFIG_PATH);

if (!inContainer) {
  const args = process.argv.slice(2);
  const out = execFileSync(
    "docker",
    ["exec", "-i", CONTAINER, "node", "/scripts/n8n-dev-api-key.cjs", ...args],
    { input: fs.readFileSync(new URL(import.meta.url), "utf8") },
  ).toString();
  process.stdout.write(out);
  process.exit(0);
}

const { DatabaseSync } = await import("node:sqlite");

const config = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
const encryptionKey = config.encryptionKey;
if (!encryptionKey) {
  throw new Error("Could not read encryptionKey from the n8n config.");
}

// n8n derives the JWT secret from every other character of the encryption
// key.
let baseKey = "";
for (let i = 0; i < encryptionKey.length; i += 2) {
  baseKey += encryptionKey[i];
}
const jwtSecret = crypto.createHash("sha256").update(baseKey).digest("hex");

const db = new DatabaseSync(DB_PATH);
const user = db.prepare("select id from user limit 1").get();
if (!user) {
  throw new Error(
    "No n8n owner found. Open the n8n UI and create the owner account first.",
  );
}

function base64url(input) {
  return Buffer.from(input).toString("base64url");
}

const now = Math.floor(Date.now() / 1000);
const header = { alg: "HS256", typ: "JWT" };
const payload = {
  sub: user.id,
  iss: "n8n",
  aud: "public-api",
  jti: crypto.randomUUID(),
  iat: now,
  exp: now + 60 * 60 * 24 * 365,
};

const signingInput = `${base64url(JSON.stringify(header))}.${base64url(
  JSON.stringify(payload),
)}`;
const signature = crypto
  .createHmac("sha256", jwtSecret)
  .update(signingInput)
  .digest("base64url");
const apiKey = `${signingInput}.${signature}`;

const scopes = [
  "workflow:list",
  "workflow:read",
  "workflow:create",
  "workflow:update",
  "workflow:delete",
  "workflow:publish",
  "workflow:execute",
  "execution:list",
  "execution:read",
];

// Replace any previous key with the same label so the script is idempotent.
db.prepare("delete from user_api_keys where label = ?").run("lendloop-dev");

db.prepare(
  "insert into user_api_keys (id,userId,label,apiKey,createdAt,updatedAt,scopes,audience) values (?,?,?,?,?,?,?,?)",
).run(
  crypto.randomUUID(),
  user.id,
  "lendloop-dev",
  apiKey,
  new Date().toISOString(),
  new Date().toISOString(),
  JSON.stringify(scopes),
  "public-api",
);

db.close();

console.log(apiKey);
