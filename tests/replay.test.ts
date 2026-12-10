import { describe, expect, it } from "vitest";
import { convexTest } from "convex-test";
import { internal } from "../convex/_generated/api";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.ts");

/**
 * The delivery lease is what makes a retry work and what stops a duplicate.
 *
 * The rules it has to satisfy:
 *
 *  - `delivered` is terminal: the event is never sent again.
 *  - a `pending` lease belongs to one attempt, and expires so a crashed
 *    attempt can be recovered;
 *  - the attempt that owns the lease is identified, so a stale attempt cannot
 *    release or complete a lease a newer attempt owns.
 */
describe("delivery claims", () => {
  const EVENT = "request.created:event:1";

  it("claims an event for the first attempt", async () => {
    const t = convexTest(schema, modules);

    const claim = await t.mutation(internal.deliveryClaims.claimDelivery, {
      eventId: EVENT,
      attempt: 1,
      leaseToken: "token-1",
    });

    expect(claim.claimed).toBe(true);
    expect(claim.state).toBe("pending");
  });

  it("refuses a second claim while the lease is live", async () => {
    const t = convexTest(schema, modules);
    const now = 1_000_000;

    await t.mutation(internal.deliveryClaims.claimDelivery, {
      eventId: EVENT,
      attempt: 1,
      leaseToken: "token-1",
      now,
    });

    const second = await t.mutation(internal.deliveryClaims.claimDelivery, {
      eventId: EVENT,
      attempt: 2,
      leaseToken: "token-2",
      now: now + 1_000,
    });

    expect(second.claimed).toBe(false);
  });

  it("never re-claims an event that was delivered", async () => {
    const t = convexTest(schema, modules);
    const now = 1_000_000;

    await t.mutation(internal.deliveryClaims.claimDelivery, {
      eventId: EVENT,
      attempt: 1,
      leaseToken: "token-1",
      now,
    });
    await t.mutation(internal.deliveryClaims.completeDelivery, {
      eventId: EVENT,
      leaseToken: "token-1",
      state: "delivered",
      now,
    });

    // A later attempt, whatever its number, must not get the event back.
    for (const attempt of [2, 3, 10]) {
      const claim = await t.mutation(internal.deliveryClaims.claimDelivery, {
        eventId: EVENT,
        attempt,
        leaseToken: `token-${attempt}`,
        // Well past the lease expiry, so only the terminal state can block it.
        now: now + 10 * 60_000,
      });
      expect(claim.claimed).toBe(false);
      expect(claim.state).toBe("delivered");
    }
  });

  it("recovers a claim whose lease expired without completing", async () => {
    const t = convexTest(schema, modules);
    const now = 1_000_000;

    // An attempt claims the event and then the process dies: the lease is
    // never completed and stays `pending`.
    await t.mutation(internal.deliveryClaims.claimDelivery, {
      eventId: EVENT,
      attempt: 1,
      leaseToken: "token-1",
      now,
    });

    // While the lease is live, nobody else may take it.
    const tooEarly = await t.mutation(internal.deliveryClaims.claimDelivery, {
      eventId: EVENT,
      attempt: 2,
      leaseToken: "token-2",
      now: now + 1_000,
    });
    expect(tooEarly.claimed).toBe(false);

    // Once the lease expires, a later attempt recovers the event.
    const recovered = await t.mutation(internal.deliveryClaims.claimDelivery, {
      eventId: EVENT,
      attempt: 2,
      leaseToken: "token-2",
      now: now + 61_000,
    });
    expect(recovered.claimed).toBe(true);
    expect(recovered.recoveredStaleLease).toBe(true);
  });

  it("lets a released claim be taken by the next attempt", async () => {
    const t = convexTest(schema, modules);
    const now = 1_000_000;

    await t.mutation(internal.deliveryClaims.claimDelivery, {
      eventId: EVENT,
      attempt: 1,
      leaseToken: "token-1",
      now,
    });
    await t.mutation(internal.deliveryClaims.completeDelivery, {
      eventId: EVENT,
      leaseToken: "token-1",
      state: "released",
      now,
    });

    const retry = await t.mutation(internal.deliveryClaims.claimDelivery, {
      eventId: EVENT,
      attempt: 2,
      leaseToken: "token-2",
      now: now + 1_000,
    });
    expect(retry.claimed).toBe(true);
  });

  it("does not let a stale attempt release a lease a newer attempt owns", async () => {
    const t = convexTest(schema, modules);
    const now = 1_000_000;

    await t.mutation(internal.deliveryClaims.claimDelivery, {
      eventId: EVENT,
      attempt: 1,
      leaseToken: "token-1",
      now,
    });

    // The lease expires and attempt 2 takes it over.
    await t.mutation(internal.deliveryClaims.claimDelivery, {
      eventId: EVENT,
      attempt: 2,
      leaseToken: "token-2",
      now: now + 61_000,
    });

    // Attempt 1 comes back and tries to release the lease. It no longer owns
    // it, so the release must be refused.
    const stale = await t.mutation(internal.deliveryClaims.completeDelivery, {
      eventId: EVENT,
      leaseToken: "token-1",
      state: "released",
      now: now + 62_000,
    });
    expect(stale.updated).toBe(false);
    expect(stale.reason).toBe("lease_not_owned");

    // The current owner can still complete it.
    const owner = await t.mutation(internal.deliveryClaims.completeDelivery, {
      eventId: EVENT,
      leaseToken: "token-2",
      state: "delivered",
      now: now + 63_000,
    });
    expect(owner.updated).toBe(true);
    expect(owner.state).toBe("delivered");
  });

  it("reports the state of an event's delivery", async () => {
    const t = convexTest(schema, modules);
    const now = 1_000_000;

    expect(
      await t.mutation(internal.deliveryClaims.getDeliveryState, {
        eventId: EVENT,
      }),
    ).toBeNull();

    await t.mutation(internal.deliveryClaims.claimDelivery, {
      eventId: EVENT,
      attempt: 1,
      leaseToken: "token-1",
      now,
    });

    const state = await t.mutation(internal.deliveryClaims.getDeliveryState, {
      eventId: EVENT,
    });
    expect(state?.state).toBe("pending");
    expect(state?.attempt).toBe(1);
  });

  /**
   * The last attempt of a delivery fails. The event must not be marked
   * delivered, the lease must stay free so a later attempt can recover it,
   * and the failure must be recorded so it is visible.
   */
  it("leaves an exhausted delivery recoverable and records the failure", async () => {
    const t = convexTest(schema, modules);
    const now = 1_000_000;
    const MAX_ATTEMPTS = 3;

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const claim = await t.mutation(internal.deliveryClaims.claimDelivery, {
        eventId: EVENT,
        attempt,
        leaseToken: `token-${attempt}`,
        now: now + attempt * 1_000,
      });
      expect(claim.claimed).toBe(true);

      // The attempt fails, so the lease is released for the next one.
      await t.mutation(internal.deliveryClaims.completeDelivery, {
        eventId: EVENT,
        leaseToken: `token-${attempt}`,
        state: "released",
        now: now + attempt * 1_000,
      });

      // The final failure is recorded as an activity.
      if (attempt === MAX_ATTEMPTS) {
        await t.mutation(internal.automation.recordAutomationActivity, {
          type: "request.created.delivery_failed",
          status: "failed",
          idempotencyKey: `delivery:${EVENT}`,
          eventId: EVENT,
          detail: `Webhook delivery failed after ${attempt} attempt(s)`,
        });
      }
    }

    // The event was never delivered.
    const state = await t.mutation(internal.deliveryClaims.getDeliveryState, {
      eventId: EVENT,
    });
    expect(state?.state).toBe("released");
    expect(state?.state).not.toBe("delivered");

    // The lease is free, so a later attempt can still deliver it.
    const recovery = await t.mutation(internal.deliveryClaims.claimDelivery, {
      eventId: EVENT,
      attempt: MAX_ATTEMPTS + 1,
      leaseToken: "token-recovery",
      now: now + 10_000,
    });
    expect(recovery.claimed).toBe(true);

    // The failure is visible, and says how many attempts were made.
    const activities = await t.run(async (ctx) => {
      return ctx.db.query("automationActivity").collect();
    });
    expect(activities).toHaveLength(1);
    expect(activities[0].type).toBe("request.created.delivery_failed");
    expect(activities[0].status).toBe("failed");
    expect(activities[0].detail).toContain("3 attempt");
  });
});
