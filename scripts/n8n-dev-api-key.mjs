// Generates a valid n8n public API key for the local development instance.
//
// n8n signs API keys as JWTs with a secret derived from the instance
// encryption key: every other character of the encryption key, hashed with
// SHA-256. The key is then stored in the `user_api_keys` table.
//
// This is a LOCAL DEVELOPMENT helper. It is not needed for normal use — the
// n8n UI can create API keys under Settings > n8n API.
//
// Usage: node scripts/n8n-dev-api-key.cjs
import crypto from "node:crypto";
import fs from "node:fs";
import { execFileSync } from "node:child_process";

const CONTAINER = process.env.N8N_CONTAINER ?? "lendloop-n8n";
const DB_PATH = "/home/node/.n8n/database.sqlite";
const LOCAL_DB = "/tmp/n8n-dev.sqlite";

execFileSync("docker", ["cp", `${CONTAINER}:${DB_PATH}`, LOCAL_DB]);

const { DatabaseSync } = await import("node:sqlite");
const db = new DatabaseSync(LOCAL_DB);

const user = db.prepare("select id from user limit 1").get();
if (!user) {
  throw new Error("No n8n owner found. Open the n8n UI and create the owner account first.");
}

// Read the instance encryption key from the n8n config file.
const configRaw = execFileSync("docker", [
  "exec",
  CONTAINER,
  "cat",
  "/home/node/.n8n/config",
]).toString();
const config = JSON.parse(configRaw);
const encryptionKey = config.encryptionKey;

if (!encryptionKey) {
  throw new Error("Could not read encryptionKey from the n8n config.");
}

// Derive the JWT secret the same way n8n does.
let baseKey = "";
for (let i = 0; i < encryptionKey.length; i += 2) {
  baseKey += encryptionKey[i];
}
const jwtSecret = crypto.createHash("sha256").update(baseKey).digest("hex");

// Build the JWT manually (HS256) so we do not need the jsonwebtoken package.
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
];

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
fs.rmSync(LOCAL_DB, { force: true });

console.log(apiKey);
