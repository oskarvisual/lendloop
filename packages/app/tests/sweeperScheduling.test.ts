import { describe, expect, it } from "vitest";
import { convexTest } from "convex-test";
import { api, internal } from "../convex/_generated/api";
import schema from "../convex/schema";
import { DELIVERY_LEASE_MS } from "../convex/deliveryClaims";

const modules = import.meta.glob("../convex/**/*.ts");

/**
 * The sweeper has two drivers: a cron job and a self-scheduling chain.
 *
 * They must not both keep a chain alive, or every cron tick would start
 * another perpetual chain and the number of chains would grow without
 * bound. The cron passes `reschedule: false`; the self-scheduled run passes
 * `reschedule: true`.
 */
describe("sweeper scheduling", () => {
  it("does not reschedule when the run came from the cron", async () => {
    const t = convexTest(schema, modules);

    // A cron-driven run: `reschedule: false`. The sweep must not schedule
    // another one, so the chain does not multiply.
    const cronRun = await t.action(internal.deliverySweeper.sweepDeliveries, {
      reschedule: false,
    });
    expect(cronRun.scheduled).toBe(0);
    expect(cronRun.found).toBe(0);

    // Nothing is queued for the next interval.
    const queued = await t.run(async (ctx) => {
      return ctx.db.system.query("_scheduled_functions").collect();
    });
    const sweeps = queued.filter((row) =>
      String(row.name ?? "").includes("sweepDeliveries"),
    );
    expect(sweeps).toHaveLength(0);
  });

  it("reschedules itself when the run came from the chain", async () => {
    const t = convexTest(schema, modules);

    // A self-scheduled run: `reschedule: true`. It schedules the next one.
    await t.action(internal.deliverySweeper.sweepDeliveries, {
      reschedule: true,
    });

    const queued = await t.run(async (ctx) => {
      return ctx.db.system.query("_scheduled_functions").collect();
    });
    const sweeps = queued.filter(
      (row) =>
        String(row.name ?? "").includes("sweepDeliveries") &&
        row.state?.kind === "pending",
    );
    expect(sweeps).toHaveLength(1);
  });

  it("starts at most one chain", async () => {
    const t = convexTest(schema, modules);

    // Starting the chain twice must not leave two chains running.
    await t.mutation(internal.deliverySweeper.ensureSweeperRunning, {});
    await t.mutation(internal.deliverySweeper.ensureSweeperRunning, {});

    const queued = await t.run(async (ctx) => {
      return ctx.db.system.query("_scheduled_functions").collect();
    });
    const sweeps = queued.filter(
      (row) =>
        String(row.name ?? "").includes("sweepDeliveries") &&
        row.state?.kind === "pending",
    );
    expect(sweeps.length).toBeLessThanOrEqual(1);
  });
});

/**
 * A claim that exhausts its attempts is terminal, so an ordinary retry
 * cannot reopen it. Recovery needs the explicit admin operation.
 */
describe("requeueing a failed delivery", () => {
  const EVENT = "request.created:event:requeue";
  const PAYLOAD = {
    eventId: EVENT,
    type: "request.created",
    occurredAt: 1_000_000,
    recipientId: "users|1",
  };

  it("refuses to reopen a terminal claim through the normal path", async () => {
    const t = convexTest(schema, modules);

    await t.mutation(internal.deliveryClaims.claimDelivery, {
      eventId: EVENT,
      attempt: 1,
      leaseToken: "token-1",
      event: PAYLOAD,
    });
    await t.mutation(internal.deliveryClaims.completeDelivery, {
      eventId: EVENT,
      leaseToken: "token-1",
      state: "failed",
    });

    // An ordinary attempt cannot claim it.
    const claim = await t.mutation(internal.deliveryClaims.claimDelivery, {
      eventId: EVENT,
      attempt: 2,
      leaseToken: "token-2",
      event: PAYLOAD,
    });
    expect(claim.claimed).toBe(false);
    expect(claim.state).toBe("failed");
  });

  it("reopens a failed claim through the admin operation", async () => {
    const t = convexTest(schema, modules);

    await t.mutation(internal.deliveryClaims.claimDelivery, {
      eventId: EVENT,
      attempt: 1,
      leaseToken: "token-1",
      event: PAYLOAD,
    });
    await t.mutation(internal.deliveryClaims.completeDelivery, {
      eventId: EVENT,
      leaseToken: "token-1",
      state: "failed",
    });

    // The admin requeue: it moves the claim back to `released` and
    // schedules a fresh attempt.
    const admin = t.withIdentity({ subject: "clerk_admin", name: "Admin" });
    await admin.run(async (ctx) => {
      await ctx.db.insert("users", {
        clerkId: "clerk_admin",
        name: "Admin",
        role: "admin",
        createdAt: 1,
        updatedAt: 1,
      });
    });

    const result = await admin.mutation(
      api.deliveryAdmin.requeueFailedDelivery,
      { eventId: EVENT },
    );
    expect(result.ok).toBe(true);
    // The attempt number keeps counting up, so the backoff grows.
    expect(result.attempt).toBe(2);

    const state = await t.mutation(internal.deliveryClaims.getDeliveryState, {
      eventId: EVENT,
    });
    expect(state?.state).toBe("released");

    // And the requeued claim can now be claimed by an attempt.
    const claim = await t.mutation(internal.deliveryClaims.claimDelivery, {
      eventId: EVENT,
      attempt: 2,
      leaseToken: "token-2",
      event: PAYLOAD,
    });
    expect(claim.claimed).toBe(true);
  });
});

/**
 * The sweeper has to find expired leases even when there are more pending
 * claims than it looks at in one run.
 *
 * The old query read the first N pending claims and filtered them in memory,
 * so an expired claim behind a batch of live ones was never examined — and
 * under load it could be deferred over and over.
 */
describe("finding expired leases", () => {
  const now = 1_000_000;

  it("finds an expired lease behind a batch of live ones", async () => {
    const t = convexTest(schema, modules);

    // 60 live leases, all still running.
    for (let i = 0; i < 60; i++) {
      await t.mutation(internal.deliveryClaims.claimDelivery, {
        eventId: `live:${i}`,
        attempt: 1,
        leaseToken: `token-live-${i}`,
        event: { eventId: `live:${i}`, type: "request.created" },
        now,
      });
    }

    // One expired lease, created long ago.
    await t.mutation(internal.deliveryClaims.claimDelivery, {
      eventId: "expired:1",
      attempt: 1,
      leaseToken: "token-expired",
      event: { eventId: "expired:1", type: "request.created" },
      now: now - 10 * DELIVERY_LEASE_MS,
    });

    // The sweeper's limit is 50, so the live leases fill a whole batch. The
    // expired one still has to be found.
    const recoverable = await t.query(
      internal.deliveryClaims.findRecoverableDeliveries,
      { now, limit: 50 },
    );

    const expired = recoverable.find((r) => r.eventId === "expired:1");
    expect(expired).toBeDefined();
    expect(expired?.attempt).toBe(2);
  });
});
