import { describe, expect, it } from "vitest";
import { convexTest } from "convex-test";
import { api } from "../convex/_generated/api";
import schema from "../convex/schema";
import { deriveToolStatus, loanHoldsTool } from "../convex/lib/toolStatus";

const modules = import.meta.glob("../convex/**/*.ts");

/**
 * The tool's availability is derived from its loans, and the rules have to
 * reflect who is physically holding the tool.
 *
 * The important one: a loan holds the tool until it is **returned**, not
 * until its due date. The due date is when the loan becomes overdue, not
 * when the tool comes back.
 */

const day = 86_400_000;

function setup() {
  const t = convexTest(schema, modules);
  const alice = t.withIdentity({ subject: "clerk_alice", name: "Alice" });
  const bob = t.withIdentity({ subject: "clerk_bob", name: "Bob" });
  return { t, alice, bob };
}

describe("a loan holds the tool until it is returned", () => {
  const now = 1_700_000_000_000;

  it("keeps an overdue loan holding the tool", () => {
    // The loan started a week ago and was due yesterday, but it has not
    // been returned: the borrower still has the tool.
    const loan = {
      status: "active" as const,
      startDate: now - 7 * day,
      dueDate: now - day,
    };

    expect(loanHoldsTool(loan, now)).toBe("held");
    expect(deriveToolStatus([loan], now)).toBe("lent");
  });

  it("keeps an explicitly overdue loan holding the tool", () => {
    const loan = {
      status: "overdue" as const,
      startDate: now - 7 * day,
      dueDate: now - day,
    };

    expect(loanHoldsTool(loan, now)).toBe("held");
    expect(deriveToolStatus([loan], now)).toBe("lent");
  });

  it("releases the tool when the loan is returned", () => {
    const loan = {
      status: "returned" as const,
      startDate: now - 7 * day,
      dueDate: now - day,
    };

    expect(loanHoldsTool(loan, now)).toBe("released");
    expect(deriveToolStatus([loan], now)).toBe("available");
  });

  it("releases the tool when the loan is cancelled", () => {
    const loan = {
      status: "cancelled" as const,
      startDate: now - 7 * day,
      dueDate: now - day,
    };

    expect(loanHoldsTool(loan, now)).toBe("released");
  });

  it("does not hold the tool before the loan starts", () => {
    const loan = {
      status: "active" as const,
      startDate: now + day,
      dueDate: now + 4 * day,
    };

    expect(loanHoldsTool(loan, now)).toBe("not-yet");
    expect(deriveToolStatus([loan], now)).toBe("reserved");
  });

  it("keeps a tool lent when it is overdue and also booked for later", () => {
    const overdue = {
      status: "overdue" as const,
      startDate: now - 7 * day,
      dueDate: now - day,
    };
    const future = {
      status: "active" as const,
      startDate: now + 10 * day,
      dueDate: now + 14 * day,
    };

    // The overdue loan takes precedence: the tool is still in someone's
    // hands.
    expect(deriveToolStatus([overdue, future], now)).toBe("lent");
  });
});

describe("booking a tool that has not been returned", () => {
  it("blocks every later range while the loan is overdue", async () => {
    const { t, alice, bob } = setup();

    const { toolId } = await alice.mutation(api.tools.createTool, {
      name: "Drill",
      category: "power-tools",
    });

    // Bob acts first, so his user row exists (it is created lazily on his
    // first authenticated call).
    await bob.mutation(api.requests.createRequest, {
      toolId,
      startDate: "2099-01-02",
      endDate: "2099-01-08",
    });

    // A loan that started in the past and is due in the past: it is
    // overdue, and it has not been returned. Alice owns the tool and Bob
    // borrowed it, so Alice is the lender.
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

    const loan = await t.run(async (ctx) => {
      const request = await ctx.db.insert("borrowRequests", {
        toolId,
        borrowerId: borrower!._id,
        lenderId: owner!._id,
        startDate: Date.now() - 10 * day,
        endDate: Date.now() - 2 * day,
        status: "approved",
        createdAt: 1,
        updatedAt: 1,
      });
      return ctx.db.insert("loans", {
        toolId,
        requestId: request,
        lenderId: owner!._id,
        borrowerId: borrower!._id,
        startDate: Date.now() - 10 * day,
        dueDate: Date.now() - 2 * day,
        status: "active",
        createdAt: 1,
        updatedAt: 1,
      });
    });

    // The tool is still lent: the borrower has it.
    const tool = await alice.query(api.tools.getTool, { toolId });
    expect(tool?.status).toBe("lent");

    // A request for a range well after the due date is refused: we do not
    // know when the tool comes back.
    await expect(
      bob.mutation(api.requests.createRequest, {
        toolId,
        startDate: "2099-06-01",
        endDate: "2099-06-08",
      }),
    ).rejects.toThrow(/has not been returned yet/i);

    // Once it is returned, the tool can be booked again.
    await alice.mutation(api.loans.markReturned, { loanId: loan });

    const after = await alice.query(api.tools.getTool, { toolId });
    expect(after?.status).toBe("available");

    const { requestId } = await bob.mutation(api.requests.createRequest, {
      toolId,
      startDate: "2099-06-01",
      endDate: "2099-06-08",
    });
    expect(requestId).toBeTruthy();
  });
});

describe("requesting an unavailable tool", () => {
  it("is refused by the backend, not only by the UI", async () => {
    const { alice, bob } = setup();

    const { toolId } = await alice.mutation(api.tools.createTool, {
      name: "Drill",
      category: "power-tools",
    });

    // The owner marks it unavailable — for example while it is being
    // repaired.
    await alice.mutation(api.tools.updateTool, {
      toolId,
      status: "unavailable",
    });

    // The UI disables the button, but the button is not a security
    // boundary: the mutation has to refuse it too.
    await expect(
      bob.mutation(api.requests.createRequest, {
        toolId,
        startDate: "2099-01-02",
        endDate: "2099-01-08",
      }),
    ).rejects.toThrow(/not available for borrowing/i);
  });

  it("is allowed again once the owner marks it available", async () => {
    const { alice, bob } = setup();

    const { toolId } = await alice.mutation(api.tools.createTool, {
      name: "Drill",
      category: "power-tools",
    });

    await alice.mutation(api.tools.updateTool, { toolId, status: "unavailable" });
    await alice.mutation(api.tools.updateTool, { toolId, status: "available" });

    const { requestId } = await bob.mutation(api.requests.createRequest, {
      toolId,
      startDate: "2099-01-02",
      endDate: "2099-01-08",
    });
    expect(requestId).toBeTruthy();
  });
});

describe("returning a loan", () => {
  it("emits an event so the other party is told", async () => {
    const { t, alice, bob } = setup();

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

    const scheduledBefore = await scheduledEvents(t);
    expect(
      scheduledBefore.filter((e) => e.type === "request.returned"),
    ).toHaveLength(0);

    // The borrower hands the tool back.
    await bob.mutation(api.loans.markReturned, { loanId });

    // The event is scheduled for delivery. n8n writes the activity row back
    // when it has processed it, so the assertion is on the scheduled event.
    const scheduledAfter = await scheduledEvents(t);
    const returned = scheduledAfter.filter(
      (e) => e.type === "request.returned",
    );
    expect(returned).toHaveLength(1);

    // The recipient is the lender: the tool is coming back to them.
    expect(returned[0].recipientId).toBeTruthy();
    expect(returned[0].requestId).toBe(requestId);
    expect(returned[0].loanId).toBe(loanId);

    // The request itself moved to `returned`.
    const request = await t.run(async (ctx) => {
      return ctx.db.get(requestId);
    });
    expect(request?.status).toBe("returned");
  });
});

/** The events that have been scheduled for delivery. */
async function scheduledEvents(t: ReturnType<typeof convexTest>) {
  return t.run(async (ctx) => {
    const rows = await ctx.db.system.query("_scheduled_functions").collect();
    const events: Array<{
      type: string;
      recipientId: string;
      requestId?: string;
      loanId?: string;
    }> = [];

    for (const row of rows) {
      const args = row.args?.[0] as
        | { event?: { type?: string; recipientId?: string; requestId?: string; loanId?: string } }
        | undefined;
      const event = args?.event;
      if (!event || typeof event.type !== "string") {
        continue;
      }
      events.push({
        type: event.type,
        recipientId: event.recipientId ?? "",
        requestId: event.requestId,
        loanId: event.loanId,
      });
    }

    return events;
  });
}
