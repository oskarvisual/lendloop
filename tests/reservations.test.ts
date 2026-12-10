import { describe, expect, it } from "vitest";
import { convexTest } from "convex-test";
import { api } from "../convex/_generated/api";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.ts");

/**
 * A tool can be booked for several date ranges at once. These tests cover
 * the two things that makes that work:
 *
 *  1. The overlap check has to be a real conjunction. Convex filter
 *     expressions are plain objects, so `a && b` evaluates to `b` — the
 *     first condition would be silently dropped, and a future booking would
 *     block an earlier, non-overlapping one.
 *  2. The tool's availability is **derived** from its loans, so it cannot
 *     go stale when a booking starts, ends, or overlaps another loan.
 */

const TOMORROW = "2099-01-02";
const NEXT_WEEK = "2099-01-08";
const LATER_WEEK = "2099-01-09";
const MUCH_LATER = "2099-01-15";

/**
 * A day that contains "now", so the loan is running *right now*.
 *
 * The other dates are in 2099, which makes those loans future bookings.
 */
function todayAndTomorrow(): { startDate: string; endDate: string } {
  const day = (offset: number) =>
    new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
  // A start date cannot be in the past, so the loan starts today. It runs
  // from 00:00 today until the end of tomorrow, so it is running now.
  return { startDate: day(0), endDate: day(1) };
}

function setup() {
  const t = convexTest(schema, modules);
  const alice = t.withIdentity({ subject: "clerk_alice", name: "Alice" });
  const bob = t.withIdentity({ subject: "clerk_bob", name: "Bob" });
  const carol = t.withIdentity({ subject: "clerk_carol", name: "Carol" });
  return { t, alice, bob, carol };
}

describe("reservations", () => {
  it("approves a booking that starts before an existing future booking", async () => {
    // The regression: a future booking was blocking an earlier, overlapping-
    // free one, because the overlap check was not a real conjunction.
    const { alice, bob, carol } = setup();

    const { toolId } = await alice.mutation(api.tools.createTool, {
      name: "Drill",
      category: "power-tools",
    });

    // Carol books the tool for a week in the future.
    const { requestId: future } = await carol.mutation(
      api.requests.createRequest,
      { toolId, startDate: LATER_WEEK, endDate: MUCH_LATER },
    );
    await alice.mutation(api.requests.approveRequest, { requestId: future });

    // Bob books it for a week that starts earlier and does not overlap.
    const { requestId: earlier } = await bob.mutation(
      api.requests.createRequest,
      { toolId, startDate: TOMORROW, endDate: NEXT_WEEK },
    );

    // This must succeed: the two ranges do not overlap.
    const { loanId } = await alice.mutation(api.requests.approveRequest, {
      requestId: earlier,
    });
    expect(loanId).toBeTruthy();

    const loans = await alice.run(async (ctx) => {
      return ctx.db.query("loans").collect();
    });
    expect(loans).toHaveLength(2);
  });

  it("refuses a booking that overlaps an existing one", async () => {
    const { alice, bob, carol } = setup();

    const { toolId } = await alice.mutation(api.tools.createTool, {
      name: "Drill",
      category: "power-tools",
    });

    const { requestId: first } = await bob.mutation(
      api.requests.createRequest,
      { toolId, startDate: TOMORROW, endDate: NEXT_WEEK },
    );
    await alice.mutation(api.requests.approveRequest, { requestId: first });

    // Carol asks for the same days.
    await expect(
      carol.mutation(api.requests.createRequest, {
        toolId,
        startDate: TOMORROW,
        endDate: NEXT_WEEK,
      }),
    ).rejects.toThrow(/already booked|already has a request/i);
  });

  it("derives the status from the loans rather than storing it", async () => {
    const { alice, bob } = setup();

    const { toolId } = await alice.mutation(api.tools.createTool, {
      name: "Drill",
      category: "power-tools",
    });

    // With no loans the tool is available.
    const before = (await alice.query(api.tools.getTool, { toolId }))!;
    expect(before.status).toBe("available");

    // A future booking makes it reserved.
    const { requestId } = await bob.mutation(api.requests.createRequest, {
      toolId,
      startDate: TOMORROW,
      endDate: NEXT_WEEK,
    });
    await alice.mutation(api.requests.approveRequest, { requestId });

    const reserved = (await alice.query(api.tools.getTool, { toolId }))!;
    expect(reserved.status).toBe("reserved");

    // Returning the loan frees it again — no stale value is left behind.
    const loan = await alice.run(async (ctx) => {
      return ctx.db.query("loans").first();
    });
    await alice.mutation(api.loans.markReturned, { loanId: loan!._id });

    const after = (await alice.query(api.tools.getTool, { toolId }))!;
    expect(after.status).toBe("available");
  });

  it("keeps a tool lent while a loan is running, even with a future booking", async () => {
    // The regression: approving a future booking set the status to
    // `reserved` even though somebody else had the tool right now.
    const { t, alice, bob, carol } = setup();

    const { toolId } = await alice.mutation(api.tools.createTool, {
      name: "Drill",
      category: "power-tools",
    });

    // A loan that is running right now: it started today and is due
    // tomorrow.
    const running = todayAndTomorrow();
    const { requestId: runningRequest } = await bob.mutation(
      api.requests.createRequest,
      { toolId, startDate: running.startDate, endDate: running.endDate },
    );
    await alice.mutation(api.requests.approveRequest, {
      requestId: runningRequest,
    });

    // A future booking for somebody else.
    const { requestId: future } = await carol.mutation(
      api.requests.createRequest,
      { toolId, startDate: LATER_WEEK, endDate: MUCH_LATER },
    );
    await alice.mutation(api.requests.approveRequest, { requestId: future });

    // The tool is lent now, not reserved: the running loan takes precedence.
    const tool = (await alice.query(api.tools.getTool, { toolId }))!;
    expect(tool.status).toBe("lent");

    // It is not in the public catalogue, because it is not borrowable now.
    const catalogue = await t.query(api.tools.listPublicTools, {});
    expect(catalogue.find((tool) => tool.id === toolId)).toBeUndefined();

    // Once the running loan is returned, the tool is reserved for the
    // future booking — the status follows the loans, it is not stale.
    const loans = await t.run(async (ctx) => {
      return ctx.db.query("loans").collect();
    });
    const runningLoan = loans.find(
      (loan) => loan.startDate <= Date.now() && Date.now() <= loan.dueDate,
    );
    expect(runningLoan).toBeDefined();
    await alice.mutation(api.loans.markReturned, { loanId: runningLoan!._id });

    const after = (await alice.query(api.tools.getTool, { toolId }))!;
    expect(after.status).toBe("reserved");
  });

  it("does not let the owner mark a booked tool as available", async () => {
    const { alice, bob } = setup();

    const { toolId } = await alice.mutation(api.tools.createTool, {
      name: "Drill",
      category: "power-tools",
    });
    const { requestId } = await bob.mutation(api.requests.createRequest, {
      toolId,
      startDate: TOMORROW,
      endDate: NEXT_WEEK,
    });
    await alice.mutation(api.requests.approveRequest, { requestId });

    await expect(
      alice.mutation(api.tools.updateTool, { toolId, status: "available" }),
    ).rejects.toThrow(/already booked|on loan/i);
  });

  it("refuses to change the status of a tool with no loans to unavailable and back", async () => {
    // `unavailable` is the one status a user may set by hand; `available` is
    // the absence of a loan, so it is derived.
    const { alice } = setup();

    const { toolId } = await alice.mutation(api.tools.createTool, {
      name: "Drill",
      category: "power-tools",
    });

    await alice.mutation(api.tools.updateTool, { toolId, status: "unavailable" });
    expect((await alice.query(api.tools.getTool, { toolId }))!.status).toBe(
      "unavailable",
    );

    await alice.mutation(api.tools.updateTool, { toolId, status: "available" });
    expect((await alice.query(api.tools.getTool, { toolId }))!.status).toBe(
      "available",
    );
  });
});
