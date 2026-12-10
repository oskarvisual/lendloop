#!/usr/bin/env node
// Exercises the delivery retry path against the real Convex deployment.
//
// The webhook URL points at a port with nothing listening, so every attempt
// fails. The point is to check that:
//
//  - the failure is reported and a retry is scheduled;
//  - the delivery lease is released, so a later attempt can still deliver;
//  - the event is never marked as delivered without a successful send.
//
// Internal functions are invoked through the Convex CLI, which authenticates
// with the deployment's admin key.
//
// Usage: node scripts/validate-delivery-retry.mjs
import { execFileSync } from "node:child_process";

const CONVEX_URL = process.env.CONVEX_SELF_HOSTED_URL ?? "http://127.0.0.1:3210";
const CONVEX_ADMIN_KEY =
  process.env.CONVEX_SELF_HOSTED_ADMIN_KEY ?? "";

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
    { encoding: "utf8", stdio: "pipe" },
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
    { encoding: "utf8" },
  );
  try {
    return JSON.parse(output);
  } catch {
    return output;
  }
}

const EVENT = {
  eventId: `delivery-retry-probe:${Date.now()}`,
  type: "request.created",
  occurredAt: Date.now(),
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

  console.log("\n5. The same event delivers once the webhook is back");
  {
    // Put the real webhook back and deliver the same event again. This is
    // the recovery path: the event id is unchanged, so the operation stays
    // deduplicated.
    setWebhook(LIVE_WEBHOOK);
    const result = convexCall("delivery:deliverEvent", {
      event: EVENT,
      attempt: 4,
    });

    // The scheduled backoff retry may have won the race and delivered the
    // event already. Either way the event must end up delivered — the point
    // is that it is recoverable, not that a particular attempt won.
    check(
      "the event is delivered after the webhook comes back",
      result?.delivered === true || result?.reason === "not_claimed",
      JSON.stringify(result),
    );

    const state = convexCall("deliveryClaims:getDeliveryState", {
      eventId: EVENT.eventId,
    });
    check(
      "the lease is now delivered",
      state?.state === "delivered",
      JSON.stringify(state),
    );

    // And it stays delivered: a further attempt cannot re-claim it.
    const after = convexCall("delivery:deliverEvent", {
      event: EVENT,
      attempt: 5,
    });
    check(
      "a further attempt cannot re-claim a delivered event",
      after?.reason === "not_claimed" && after?.state === "delivered",
      JSON.stringify(after),
    );
  }
} finally {
  setWebhook(LIVE_WEBHOOK);
  console.log(`\n(webhook restored to ${LIVE_WEBHOOK})`);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
