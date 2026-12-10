#!/usr/bin/env node
// Signs an activity write-back and sends it twice, to check that repeating a
// request returns the stored result instead of a conflict.
//
// Usage: node scripts/probe-repeat.mjs
import crypto from "node:crypto";
import http from "node:http";

const SECRET = process.env.N8N_SHARED_SECRET ?? "dev-n8n-shared-secret-change-me";
const HOST = "127.0.0.1";
const PORT = 3211;
const PATH = "/api/automation/activity";

const EVENT_ID = `repeat-probe:${Date.now()}`;
const IDEMPOTENCY_KEY = `${EVENT_ID}:key`;

// The exact bytes that are sent, and the same bytes that are signed.
const payload = {
  type: "request.created",
  status: "success",
  idempotencyKey: IDEMPOTENCY_KEY,
  eventId: EVENT_ID,
  detail: "probe",
};

// Both sides canonicalise the body (sorted keys) before hashing, so the
// signature does not depend on the key order of the JSON.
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

const body = canonicalize(payload);

function send(signature, timestamp, eventId, payload) {
  return new Promise((resolve) => {
    const request = http.request(
      {
        host: HOST,
        port: PORT,
        path: PATH,
        method: "POST",
        headers: {
          Authorization: `Bearer ${SECRET}`,
          "Content-Type": "application/json",
          "x-lendloop-signature": `sha256=${signature}`,
          "x-lendloop-timestamp": String(timestamp),
          "x-lendloop-event-id": eventId,
          "Content-Length": Buffer.byteLength(payload),
        },
      },
      (response) => {
        let data = "";
        response.on("data", (chunk) => (data += chunk));
        response.on("end", () =>
          resolve({ status: response.statusCode, body: data }),
        );
      },
    );
    request.on("error", (error) => resolve({ status: 0, body: error.message }));
    request.write(payload);
    request.end();
  });
}

async function attempt(label, eventIdOverride) {
  const timestamp = Date.now();
  const eventId = eventIdOverride ?? EVENT_ID;
  const canonical = [
    "POST",
    PATH,
    String(timestamp),
    eventId,
    body,
  ].join("\n");
  const signature = crypto
    .createHmac("sha256", SECRET)
    .update(canonical)
    .digest("hex");

  const result = await send(signature, timestamp, eventId, body);
  console.log(`${label}: HTTP ${result.status} ${result.body}`);
  return result;
}

console.log(`event id: ${EVENT_ID}`);
await attempt("first call            ");
await attempt("second call (same event)");
await attempt("third call  (same event)");
// A different attempt of the same logical operation: the operation key is the
// same, so the effect must not run again and the stored result is returned.
await attempt("fourth call (new event)", `${EVENT_ID}:retry`);
