#!/usr/bin/env node
// Exercises the delivery retry and recovery paths against the real Convex
// deployment.
//
// The scenarios:
//
//  1. A delivery that fails while the webhook is down is reported, and a
//     retry is scheduled.
//  2. The lease is released, so a later attempt can take it.
//  3. The event is never marked delivered without a successful send.
//  4. The same event delivers once the webhook comes back — the scheduled
//     retry picks it up.
//  5. An event that exhausts its attempts ends in the terminal `failed`
//     state, is recorded, and is not re-driven by the sweeper.
//
// The webhook is pointed at a dead port for the parts that need it, and
// restored afterwards.
//
// Usage:
//   CONVEX_SELF_HOSTED_URL=... CONVEX_SELF_HOSTED_ADMIN_KEY=... \
//     node scripts/validate-delivery-retry.mjs
import { execFileSync } from "node:child_process";
import path from "node:path";

// The Convex CLI resolves the deployment from the package it runs in,
// so it is always invoked from the app package.
const APP_DIR = path.join(import.meta.dirname, "..", "packages", "app");

const CONVEX_URL = process.env.CONVEX_SELF_HOSTED_URL ?? "http://127.0.0.1:3210";
const CONVEX_ADMIN_KEY = process.env.CONVEX_SELF_HOSTED_ADMIN_KEY ?? "";

// The port n8n listens on, so the webhook can be restored afterwards.
const LIVE_WEBHOOK = "http://host.docker.internal:5678/webhook/lendloop-events";
// A port with nothing listening, so the delivery attempt fails.
const DEAD_WEBHOOK = "http://host.docker.internal:59999/webhook/lendloop-events";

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

/** Point the Convex deployment's webhook at a different URL. */
function setWebhook(url) {
  execFileSync(
    "npx",
    [
      "convex",
      "env",
      "set",
      "AUTOMATION_WEBHOOK_URL",
      url,
      "--url",
      CONVEX_URL,
      "--admin-key",
      CONVEX_ADMIN_KEY,
    ],
    // The Convex CLI resolves the deployment from the package it runs in.
    { encoding: "utf8", stdio: "pipe", cwd: APP_DIR },
  );
}

/** Call a Convex function (public or internal) through the CLI. */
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

/** Run an inline Convex query. */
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

const stamp = Date.now();

const EVENT = {
  eventId: `delivery-retry-probe:${stamp}`,
  type: "request.created",
  occurredAt: stamp,
  recipientId: "users|probe",
};

// Point the webhook at a dead port for the duration of the test. The URL is
// restored afterwards, whatever happens.
setWebhook(DEAD_WEBHOOK);
console.log(`\n(webhook pointed at ${DEAD_WEBHOOK})`);

try {
  console.log("\n1. The delivery action reports a failure when the webhook is down");
  {
    const result = convexCall("delivery:deliverEvent", {
      event: EVENT,
      attempt: 1,
    });
    check(
      "delivery reports a failure",
      result?.delivered === false,
      JSON.stringify(result),
    );
    check(
      "the failure is scheduled for a retry",
      result?.reason === "retrying" || result?.reason === "error",
      JSON.stringify(result),
    );
  }

  console.log("\n2. The delivery lease was released, so a later attempt can deliver");
  {
    const state = convexCall("deliveryClaims:getDeliveryState", {
      eventId: EVENT.eventId,
    });
    check(
      "the lease is not marked delivered",
      state?.state !== "delivered",
      JSON.stringify(state),
    );
    check(
      "the lease is free for another attempt",
      state?.state === "released" || state?.state === "pending",
      JSON.stringify(state),
    );
  }

  console.log("\n3. A later attempt is accepted, so the event is recoverable");
  {
    const first = convexCall("delivery:deliverEvent", {
      event: EVENT,
      attempt: 2,
    });
    const second = convexCall("delivery:deliverEvent", {
      event: EVENT,
      attempt: 3,
    });
    check(
      "a later attempt is accepted",
      first?.reason !== "not_claimed",
      JSON.stringify(first),
    );
    check(
      "a later attempt is accepted again",
      second?.reason !== "not_claimed",
      JSON.stringify(second),
    );
  }

  console.log("\n4. The event is still not marked delivered");
  {
    const state = convexCall("deliveryClaims:getDeliveryState", {
      eventId: EVENT.eventId,
    });
    check(
      "still not delivered",
      state?.state !== "delivered",
      JSON.stringify(state),
    );
    check(
      "the attempt number advanced",
      (state?.attempt ?? 0) >= 2,
      JSON.stringify(state),
    );
  }

  console.log("\n5. The event delivers once the webhook is back");
  {
    // A fresh event, so the scenario above — which drove every attempt with
    // the webhook down — has not exhausted it.
    //
    // This is the realistic recovery: the webhook comes back before the
    // attempts run out, and the scheduled retry delivers the event.
    const recovering = {
      ...EVENT,
      eventId: `${EVENT.eventId}:recovering`,
    };

    // One failed attempt, with the webhook still down.
    convexCall("delivery:deliverEvent", {
      event: recovering,
      attempt: 1,
    });

    // Put the real webhook back. The retry that was scheduled while the
    // webhook was down now fires and delivers the event.
    setWebhook(LIVE_WEBHOOK);

    // Wait for the scheduled retry to run.
    await sleep(12_000);

    const state = convexCall("deliveryClaims:getDeliveryState", {
      eventId: recovering.eventId,
    });
    check(
      "the event is delivered after the webhook comes back",
      state?.state === "delivered",
      JSON.stringify(state),
    );

    // And it stays delivered: a further attempt cannot re-claim it.
    const after = convexCall("delivery:deliverEvent", {
      event: recovering,
      attempt: 9,
    });
    check(
      "a further attempt cannot re-claim a delivered event",
      after?.reason === "not_claimed" && after?.state === "delivered",
      JSON.stringify(after),
    );
  }

  console.log("\n6. An event that exhausts its attempts is terminal, not retried");
  {
    // Point the webhook at the dead port again, so the attempts really fail.
    setWebhook(DEAD_WEBHOOK);

    // A separate event, driven through every attempt with the webhook down.
    // It must end in the terminal `failed` state, so the sweeper stops
    // re-driving it.
    const exhausted = {
      ...EVENT,
      eventId: `${EVENT.eventId}:exhausted`,
    };

    for (const attempt of [1, 2, 3]) {
      convexCall("delivery:deliverEvent", {
        event: exhausted,
        attempt,
      });
    }

    const state = convexCall("deliveryClaims:getDeliveryState", {
      eventId: exhausted.eventId,
    });
    check(
      "the event is not delivered",
      state?.state !== "delivered",
      JSON.stringify(state),
    );
    check(
      "the claim is terminal",
      state?.state === "failed",
      JSON.stringify(state),
    );

    // The sweeper must not pick it up.
    const recoverable = convexCall(
      "deliveryClaims:findRecoverableDeliveries",
      {},
    );
    const found = Array.isArray(recoverable)
      ? recoverable.find((r) => r.eventId === exhausted.eventId)
      : undefined;
    check("the sweeper ignores it", found === undefined, JSON.stringify(found));

    // The failure is recorded and visible.
    const activities = convexQuery(
      `const a = await ctx.db.query("automationActivity").filter(q => q.eq(q.field("eventId"), "${exhausted.eventId}")).collect(); return a.map(x => ({type: x.type, status: x.status, detail: x.detail}));`,
    );
    check(
      "the failure is recorded",
      Array.isArray(activities) &&
        activities.length === 1 &&
        activities[0].type === "request.created.delivery_failed",
      JSON.stringify(activities),
    );
    check(
      "the failure says how many attempts were made",
      Array.isArray(activities) &&
        activities[0].detail?.includes("3 attempt"),
      JSON.stringify(activities),
    );
  }
} finally {
  setWebhook(LIVE_WEBHOOK);
  console.log(`\n(webhook restored to ${LIVE_WEBHOOK})`);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
