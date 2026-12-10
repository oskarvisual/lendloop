import { describe, expect, it } from "vitest";
import { convexTest } from "convex-test";
import { api, internal } from "../convex/_generated/api";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.ts");

/**
 * An event must never be lost.
 *
 * The delivery action creates the claim row when it starts. If it died
 * before that, there was no row and the sweeper had nothing to recover.
 * So the event is recorded in the **same mutation** as the business change,
 * before the delivery is scheduled.
 */

function setup() {
  const t = convexTest(schema, modules);
  const alice = t.withIdentity({ subject: "clerk_alice", name: "Alice" });
  const bob = t.withIdentity({ subject: "clerk_bob", name: "Bob" });
  return { t, alice, bob };
}

/** The claims in the delivery table. */
async function claims(t: ReturnType<typeof convexTest>) {
  return t.run(async (ctx) => {
    return ctx.db.query("deliveryClaims").collect();
  });
}

describe("recording an event before it is delivered", () => {
  it("records the payload when the business change happens", async () => {
    const { t, alice, bob } = setup();

    const { toolId } = await alice.mutation(api.tools.createTool, {
      name: "Drill",
      category: "power-tools",
    });
    await bob.mutation(api.requests.createRequest, {
      toolId,
      startDate: "2099-01-02",
      endDate: "2099-01-08",
    });

    // The event is on disk already, even though the delivery action has not
    // run.
    const rows = await claims(t);
    expect(rows).toHaveLength(1);
    expect(rows[0].state).toBe("queued");
    expect(rows[0].event).toBeDefined();
    expect((rows[0].event as { type?: string }).type).toBe("request.created");
  });

  it("the sweeper finds a queued event and drives it", async () => {
    const { t, alice, bob } = setup();

    const { toolId } = await alice.mutation(api.tools.createTool, {
      name: "Drill",
      category: "power-tools",
    });
    await bob.mutation(api.requests.createRequest, {
      toolId,
      startDate: "2099-01-02",
      endDate: "2099-01-08",
    });

    // The event was recorded but never delivered — the action that was
    // supposed to deliver it died first.
    const recoverable = await t.query(
      internal.deliveryClaims.findRecoverableDeliveries,
      { now: Date.now() },
    );
    expect(recoverable).toHaveLength(1);
    expect(recoverable[0].state).toBe("queued");
    // A queued event has never been attempted, so it is attempt one.
    expect(recoverable[0].attempt).toBe(1);
    expect(recoverable[0].event).toBeDefined();
  });

  it("the first attempt claims the recorded event", async () => {
    const { t, alice, bob } = setup();

    const { toolId } = await alice.mutation(api.tools.createTool, {
      name: "Drill",
      category: "power-tools",
    });
    await bob.mutation(api.requests.createRequest, {
      toolId,
      startDate: "2099-01-02",
      endDate: "2099-01-08",
    });

    const rows = await claims(t);
    const eventId = rows[0].eventId;
    const event = rows[0].event;

    const claim = await t.mutation(internal.deliveryClaims.claimDelivery, {
      eventId,
      attempt: 1,
      leaseToken: "token-1",
      event,
    });

    expect(claim.claimed).toBe(true);
    expect(claim.tookQueuedEvent).toBe(true);

    // The claim is now owned by the attempt.
    const after = await t.run(async (ctx) => {
      return ctx.db
        .query("deliveryClaims")
        .withIndex("by_eventId", (q) => q.eq("eventId", eventId))
        .unique();
    });
    expect(after?.state).toBe("pending");
    expect(after?.leaseToken).toBe("token-1");
  });

  it("recording the same event twice does not disturb the claim", async () => {
    const { t, alice, bob } = setup();

    const { toolId } = await alice.mutation(api.tools.createTool, {
      name: "Drill",
      category: "power-tools",
    });
    await bob.mutation(api.requests.createRequest, {
      toolId,
      startDate: "2099-01-02",
      endDate: "2099-01-08",
    });

    const rows = await claims(t);
    const eventId = rows[0].eventId;

    // The claim is taken by an attempt.
    await t.mutation(internal.deliveryClaims.claimDelivery, {
      eventId,
      attempt: 1,
      leaseToken: "token-1",
      event: rows[0].event,
    });

    // A late recording must not reset it.
    const recorded = await t.mutation(
      internal.deliveryClaims.recordPendingDelivery,
      { eventId, event: rows[0].event },
    );
    expect(recorded.recorded).toBe(false);

    const after = await t.run(async (ctx) => {
      return ctx.db
        .query("deliveryClaims")
        .withIndex("by_eventId", (q) => q.eq("eventId", eventId))
        .unique();
    });
    expect(after?.state).toBe("pending");
    expect(after?.leaseToken).toBe("token-1");
  });
});

describe("approving a request whose dates have passed", () => {
  it("is refused, with a message that says what to do", async () => {
    const { t, alice, bob } = setup();

    const { toolId } = await alice.mutation(api.tools.createTool, {
      name: "Drill",
      category: "power-tools",
    });

    // Bob acts first, so his user row exists.
    await bob.mutation(api.requests.createRequest, {
      toolId,
      startDate: "2099-01-02",
      endDate: "2099-01-08",
    });

    // A request made for a range that has already passed. It is created
    // directly, because `createRequest` would refuse a past start date.
    const owner = await t.run(async (ctx) => {
      return ctx.db
        .query("users")
        .filter((q) => q.eq(q.field("clerkId"), "clerk_alice"))
        .first();
    });
    const borrower = await t.run(async (ctx) => {
      return ctx.db
        .query("users")
        .filter((q) => q.eq(q.field("clerkId"), "clerk_bob"))
        .first();
    });

    const requestId = await t.run(async (ctx) => {
      return ctx.db.insert("borrowRequests", {
        toolId,
        borrowerId: borrower!._id,
        lenderId: owner!._id,
        startDate: Date.now() - 10 * 86_400_000,
        endDate: Date.now() - 2 * 86_400_000,
        status: "pending",
        createdAt: Date.now() - 12 * 86_400_000,
        updatedAt: Date.now() - 12 * 86_400_000,
      });
    });

    // Approving it would create a loan that was overdue the moment it was
    // born, and the reminder workflow would chase a borrower for a loan
    // that never had a useful delivery window.
    await expect(
      alice.mutation(api.requests.approveRequest, { requestId }),
    ).rejects.toThrow(/dates have passed/i);

    // No loan was created.
    const loans = await t.run(async (ctx) => {
      return ctx.db.query("loans").collect();
    });
    expect(loans).toHaveLength(0);
  });

  it("still approves a request whose range is still valid", async () => {
    const { alice, bob } = setup();

    const { toolId } = await alice.mutation(api.tools.createTool, {
      name: "Drill",
      category: "power-tools",
    });
    const { requestId } = await bob.mutation(api.requests.createRequest, {
      toolId,
      startDate: "2099-01-02",
      endDate: "2099-01-08",
    });

    const { loanId } = await alice.mutation(api.requests.approveRequest, {
      requestId,
    });
    expect(loanId).toBeTruthy();
  });
});

describe("finding a running sweeper chain", () => {
  it("does not start a second chain when one is scheduled further out", async () => {
    // The regression: the "already running" check only looked at the next
    // interval, so a sweep scheduled further out did not count and every
    // call started another chain. The number of chains grew without bound.
    const t = convexTest(schema, modules);

    // Schedule a sweep far in the future. The system table is read-only, so
    // the schedule goes through the scheduler.
    await t.run(async (ctx) => {
      await ctx.scheduler.runAfter(
        10 * 60_000,
        internal.deliverySweeper.sweepDeliveries,
        { reschedule: false },
      );
    });

    const result = await t.mutation(
      internal.deliverySweeper.ensureSweeperRunning,
      {},
    );

    // The sweep further out is still a running chain.
    expect(result.started).toBe(false);
  });

  it("counts a pending sweep as a running chain", async () => {
    const t = convexTest(schema, modules);

    // The first call starts the chain.
    const first = await t.mutation(
      internal.deliverySweeper.ensureSweeperRunning,
      {},
    );
    expect(first.started).toBe(true);

    // The second call sees the pending sweep and does not start another.
    const second = await t.mutation(
      internal.deliverySweeper.ensureSweeperRunning,
      {},
    );
    expect(second.started).toBe(false);
  });

  it("does not count a cancelled sweep as a running chain", async () => {
    const t = convexTest(schema, modules);

    // Start the chain.
    const first = await t.mutation(
      internal.deliverySweeper.ensureSweeperRunning,
      {},
    );
    expect(first.started).toBe(true);

    // Find the scheduled sweep and cancel it.
    const scheduled = await t.run(async (ctx) => {
      return ctx.db.system.query("_scheduled_functions").collect();
    });
    const sweep = scheduled.find(
      (row) =>
        String(row.name ?? "").includes("sweepDeliveries") &&
        row.state?.kind === "pending",
    );
    expect(sweep).toBeDefined();

    await t.run(async (ctx) => {
      await ctx.scheduler.cancel(sweep!._id);
    });

    // A cancelled sweep is not a running chain, so a new one is started.
    // Without the state filter the sweep's future scheduled time would make
    // this conclude that a chain was already alive — and the sweeper would
    // never start again.
    const after = await t.mutation(
      internal.deliverySweeper.ensureSweeperRunning,
      {},
    );
    expect(after.started).toBe(true);
  });
});
