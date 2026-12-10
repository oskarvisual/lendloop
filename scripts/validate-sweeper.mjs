#!/usr/bin/env node
// Exercises the *recovery* path: an event that is not being driven any more
// must be picked up and delivered.
//
// The scenarios:
//
//  1. A lease that was released but whose retry never got scheduled — the
//     gap that existed when the release and the schedule were two separate
//     calls. The sweeper must find it and deliver it.
//  2. A lease whose owner died while holding it — the lease expires, and the
//     sweeper must find it and deliver it.
//
// Usage:
//   CONVEX_SELF_HOSTED_URL=... CONVEX_SELF_HOSTED_ADMIN_KEY=... \
//     node scripts/validate-sweeper.mjs
import { execFileSync } from "node:child_process";
import path from "node:path";

// The Convex CLI resolves the deployment from the package it runs in,
// so it is always invoked from the app package.
const APP_DIR = path.join(import.meta.dirname, "..", "packages", "app");

const CONVEX_URL = process.env.CONVEX_SELF_HOSTED_URL ?? "http://127.0.0.1:3210";
const CONVEX_ADMIN_KEY = process.env.CONVEX_SELF_HOSTED_ADMIN_KEY ?? "";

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

function convexCall(functionName, args) {
  const output = execFileSync(
    "npx",
    [
      "convex",
      "run",
      functionName,
      JSON.stringify(args),
      "--url",
      CONVEX_URL,
      "--admin-key",
      CONVEX_ADMIN_KEY,
    ],
    // The Convex CLI resolves the deployment from the package it runs in.
    { encoding: "utf8", cwd: APP_DIR },
  );
  try {
    return JSON.parse(output);
  } catch {
    return output;
  }
}

function convexQuery(js) {
  const output = execFileSync(
    "npx",
    [
      "convex",
      "run",
      "--inline-query",
      js,
      "--url",
      CONVEX_URL,
      "--admin-key",
      CONVEX_ADMIN_KEY,
    ],
    // The Convex CLI resolves the deployment from the package it runs in.
    { encoding: "utf8", cwd: APP_DIR },
  );
  try {
    return JSON.parse(output);
  } catch {
    return output;
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const EVENT = {
  type: "request.created",
  occurredAt: Date.now(),
  recipientId: "users|sweeper-probe",
};

console.log("\n1. An orphaned lease is found by the sweeper");
{
  const eventId = `sweeper-probe:released:${Date.now()}`;
  const event = { ...EVENT, eventId };

  // Claim it, then release it — exactly what a failed attempt leaves
  // behind when the retry it scheduled was lost.
  convexCall("deliveryClaims:claimDelivery", {
    eventId,
    attempt: 1,
    leaseToken: "probe-token-1",
    event,
  });
  convexCall("deliveryClaims:completeDelivery", {
    eventId,
    leaseToken: "probe-token-1",
    state: "released",
  });

  // The sweeper must find it.
  const recoverable = convexCall(
    "deliveryClaims:findRecoverableDeliveries",
    {},
  );
  const found = Array.isArray(recoverable)
    ? recoverable.find((r) => r.eventId === eventId)
    : undefined;
  check("the orphaned lease is found", found !== undefined);
  check(
    "the payload travels with the claim",
    found?.event?.eventId === eventId,
    JSON.stringify(found),
  );
  check(
    "the attempt number advances",
    found?.attempt === 2,
    JSON.stringify(found),
  );
}

console.log("\n2. A lease whose owner died is found once it expires");
{
  const eventId = `sweeper-probe:stale:${Date.now()}`;
  const event = { ...EVENT, eventId };

  // Claim it and never complete it: the attempt died holding the lease.
  convexCall("deliveryClaims:claimDelivery", {
    eventId,
    attempt: 1,
    leaseToken: "probe-token-2",
    event,
  });

  const now = Date.now();
  const before = convexCall("deliveryClaims:findRecoverableDeliveries", {
    now,
  });
  const foundBefore = Array.isArray(before)
    ? before.find((r) => r.eventId === eventId)
    : undefined;
  check("a live lease is left alone", foundBefore === undefined);

  // Once the lease expires, the sweeper must find it.
  const after = convexCall("deliveryClaims:findRecoverableDeliveries", {
    now: now + 61_000,
  });
  const foundAfter = Array.isArray(after)
    ? after.find((r) => r.eventId === eventId)
    : undefined;
  check("an expired lease is found", foundAfter !== undefined);
  check(
    "the attempt number advances",
    foundAfter?.attempt === 2,
    JSON.stringify(foundAfter),
  );
}

console.log("\n3. The sweeper actually delivers what it finds");
{
  // Create a released claim with a real payload and let the sweeper run.
  const eventId = `sweeper-probe:deliver:${Date.now()}`;
  const event = { ...EVENT, eventId };

  convexCall("deliveryClaims:claimDelivery", {
    eventId,
    attempt: 1,
    leaseToken: "probe-token-3",
    event,
  });
  convexCall("deliveryClaims:completeDelivery", {
    eventId,
    leaseToken: "probe-token-3",
    state: "released",
  });

  // Run the sweeper directly.
  const result = convexCall("deliverySweeper:sweepDeliveries", {});
  check(
    "the sweeper scheduled at least one delivery",
    (result?.scheduled ?? 0) >= 1,
    JSON.stringify(result),
  );

  // Give the scheduled attempt a moment to run.
  await sleep(4_000);

  const state = convexCall("deliveryClaims:getDeliveryState", { eventId });
  check(
    "the event was delivered by the sweeper",
    state?.state === "delivered",
    JSON.stringify(state),
  );
}

console.log("\n4. The sweeper chain is self-sustaining");
{
  const rows = convexQuery(
    'const rows = await ctx.db.system.query("_scheduled_functions").collect(); return rows.filter(r => r.name && r.name.includes("deliverySweeper")).map(r => ({name: r.name, pending: r.state && r.state.kind === "pending"}));',
  );
  const pending = Array.isArray(rows)
    ? rows.filter((r) => r.pending).length
    : 0;
  check(
    "a sweep is scheduled for the next interval",
    pending >= 1,
    JSON.stringify(rows),
  );
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
