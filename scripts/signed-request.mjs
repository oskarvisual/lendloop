#!/usr/bin/env node
// Signs and sends a request to one of the Convex HTTP endpoints, the same way
// n8n does. Useful for probing the integration from a terminal.
//
// Usage:
//   node scripts/signed-request.mjs <path> <json-body> [event-id]
import crypto from "node:crypto";
import http from "node:http";

const SECRET = process.env.N8N_SHARED_SECRET ?? "dev-n8n-shared-secret-change-me";
const HOST = process.env.CONVEX_HOST ?? "127.0.0.1";
const PORT = Number(process.env.CONVEX_SITE_PORT ?? 3211);

const path = process.argv[2] ?? "/api/automation/overdue-loans";
const rawBody = process.argv[3] ?? "{}";
const eventId = process.argv[4] ?? `probe:${Date.now()}`;

/** Canonical JSON: sorted keys, so both sides agree on the digest. */
function canonicalize(value) {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value ?? null);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalize).join(",")}]`;
  }
  const keys = Object.keys(value).sort();
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${canonicalize(value[k])}`)
    .join(",")}}`;
}

const method = (process.env.CONVEX_METHOD ?? "POST").toUpperCase();
// A GET carries no body, so the signed body is the empty string.
const body = method === "GET" ? "" : canonicalize(JSON.parse(rawBody));
const timestamp = Date.now();
const canonical = [method, path, String(timestamp), eventId, body].join("\n");
const signature = crypto
  .createHmac("sha256", SECRET)
  .update(canonical)
  .digest("hex");

const req = http.request(
  {
    host: HOST,
    port: PORT,
    path,
    method,
    headers: {
      Authorization: `Bearer ${SECRET}`,
      "Content-Type": "application/json",
      "x-lendloop-signature": `sha256=${signature}`,
      "x-lendloop-timestamp": String(timestamp),
      "x-lendloop-event-id": eventId,
      "Content-Length": Buffer.byteLength(body),
    },
  },
  (res) => {
    let data = "";
    res.on("data", (chunk) => (data += chunk));
    res.on("end", () => {
      console.log(`HTTP ${res.statusCode}`);
      try {
        console.log(JSON.stringify(JSON.parse(data), null, 2));
      } catch {
        console.log(data);
      }
    });
  },
);

req.on("error", (error) => {
  console.error(error.message);
  process.exit(1);
});

req.write(body);
req.end();
