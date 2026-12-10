#!/usr/bin/env node
// Exercises the security and idempotency behaviour of the Convex HTTP
// endpoints that n8n calls.
//
// Usage: node scripts/validate-integration.mjs
import crypto from "node:crypto";
import http from "node:http";

const SECRET = process.env.N8N_SHARED_SECRET ?? "dev-n8n-shared-secret-change-me";
const HOST = "127.0.0.1";
const PORT = 3211;
const PATH = "/api/automation/activity";

let passed = 0;
let failed = 0;

function check(name, condition, detail = "") {
  if (condition) {
    passed++;
    console.log(`  PASS  ${name}`);
  } else {
    failed++;
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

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

function request({ body, signature, timestamp, eventId, path = PATH }) {
  return new Promise((resolve) => {
    const req = http.request(
      {
        host: HOST,
        port: PORT,
        path,
        method: "POST",
        headers: {
          Authorization: `Bearer ${SECRET}`,
          "Content-Type": "application/json",
          "x-lendloop-signature": signature,
          "x-lendloop-timestamp": String(timestamp),
          "x-lendloop-event-id": eventId,
          "Content-Length": Buffer.byteLength(body),
        },
      },
      (res) => {
        let data = "";
        res.on("data", (chunk) => (data += chunk));
        res.on("end", () =>
          resolve({ status: res.statusCode, body: data }),
        );
      },
    );
    req.on("error", (error) => resolve({ status: 0, body: error.message }));
    req.write(body);
    req.end();
  });
}

function sign({ body, timestamp, eventId, path = PATH, secret = SECRET }) {
  const canonical = [
    "POST",
    path,
    String(timestamp),
    eventId,
    body,
  ].join("\n");
  return crypto.createHmac("sha256", secret).update(canonical).digest("hex");
}

function payloadFor(idempotencyKey, eventId) {
  return canonicalize({
    type: "request.created",
    status: "success",
    idempotencyKey,
    eventId,
    detail: "validation probe",
  });
}

const stamp = Date.now();

console.log("\n1. Invalid signature is rejected");
{
  const eventId = `validate:${stamp}:bad-signature`;
  const body = payloadFor(`validate:${stamp}:bad-signature:key`, eventId);
  const result = await request({
    body,
    signature: "0".repeat(64),
    timestamp: stamp,
    eventId,
  });
  check("invalid signature -> 401", result.status === 401, `got ${result.status}`);
}

console.log("\n2. A signature made with the wrong secret is rejected");
{
  const eventId = `validate:${stamp}:wrong-secret`;
  const body = payloadFor(`validate:${stamp}:wrong-secret:key`, eventId);
  const result = await request({
    body,
    signature: sign({
      body,
      timestamp: stamp,
      eventId,
      secret: "not-the-secret",
    }),
    timestamp: stamp,
    eventId,
  });
  check("wrong secret -> 401", result.status === 401, `got ${result.status}`);
}

console.log("\n3. A stale timestamp is rejected");
{
  const eventId = `validate:${stamp}:stale`;
  const body = payloadFor(`validate:${stamp}:stale:key`, eventId);
  const oldTimestamp = stamp - 10 * 60 * 1000;
  const result = await request({
    body,
    signature: sign({ body, timestamp: oldTimestamp, eventId }),
    timestamp: oldTimestamp,
    eventId,
  });
  check("stale timestamp -> 401", result.status === 401, `got ${result.status}`);
}

console.log("\n4. A timestamp in the future is rejected");
{
  const eventId = `validate:${stamp}:future`;
  const body = payloadFor(`validate:${stamp}:future:key`, eventId);
  const futureTimestamp = stamp + 10 * 60 * 1000;
  const result = await request({
    body,
    signature: sign({ body, timestamp: futureTimestamp, eventId }),
    timestamp: futureTimestamp,
    eventId,
  });
  check("future timestamp -> 401", result.status === 401, `got ${result.status}`);
}

console.log("\n5. A signature cannot be moved to another path");
{
  const eventId = `validate:${stamp}:path`;
  const body = payloadFor(`validate:${stamp}:path:key`, eventId);
  const result = await request({
    body,
    // Signed for the notify path, sent to the activity path.
    signature: sign({
      body,
      timestamp: stamp,
      eventId,
      path: "/api/automation/notify",
    }),
    timestamp: stamp,
    eventId,
  });
  check("wrong path -> 401", result.status === 401, `got ${result.status}`);
}

console.log("\n6. A valid request succeeds");
{
  const eventId = `validate:${stamp}:ok`;
  const key = `validate:${stamp}:ok:key`;
  const body = payloadFor(key, eventId);
  const result = await request({
    body,
    signature: sign({ body, timestamp: stamp, eventId }),
    timestamp: stamp,
    eventId,
  });
  check("valid request -> 200", result.status === 200, `got ${result.status}`);
}

console.log("\n7. Repeating a completed operation returns the stored result");
{
  const eventId = `validate:${stamp}:replay`;
  const key = `validate:${stamp}:replay:key`;
  const body = payloadFor(key, eventId);

  const first = await request({
    body,
    signature: sign({ body, timestamp: stamp, eventId }),
    timestamp: stamp,
    eventId,
  });
  const second = await request({
    body,
    signature: sign({ body, timestamp: stamp, eventId }),
    timestamp: stamp,
    eventId,
  });

  check("first call -> 200", first.status === 200, `got ${first.status}`);
  check("repeat -> 200 (not 409)", second.status === 200, `got ${second.status}`);
  check(
    "repeat returns the same result",
    first.body === second.body,
    `${first.body} vs ${second.body}`,
  );
}

console.log("\n8. A new attempt of the same operation also returns the result");
{
  const key = `validate:${stamp}:newattempt:key`;
  const eventA = `validate:${stamp}:newattempt:a`;
  const eventB = `validate:${stamp}:newattempt:b`;
  const body = payloadFor(key, eventA);

  const first = await request({
    body,
    signature: sign({ body, timestamp: stamp, eventId: eventA }),
    timestamp: stamp,
    eventId: eventA,
  });
  const retry = await request({
    body,
    signature: sign({ body, timestamp: stamp, eventId: eventB }),
    timestamp: stamp,
    eventId: eventB,
  });

  check("first attempt -> 200", first.status === 200, `got ${first.status}`);
  check("retry -> 200", retry.status === 200, `got ${retry.status}`);
  check(
    "retry returns the same result",
    first.body === retry.body,
    `${first.body} vs ${retry.body}`,
  );
}

console.log("\n9. An oversized body is rejected");
{
  const eventId = `validate:${stamp}:big`;
  const body = JSON.stringify({
    type: "request.created",
    status: "success",
    idempotencyKey: `validate:${stamp}:big:key`,
    eventId,
    detail: "A".repeat(70_000),
  });
  const result = await request({
    body,
    signature: sign({ body, timestamp: stamp, eventId }),
    timestamp: stamp,
    eventId,
  });
  check("70 KB body -> 413", result.status === 413, `got ${result.status}`);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
