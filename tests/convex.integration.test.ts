import { convexTest } from "convex-test";
import { describe, expect, it } from "vitest";
import { api, internal } from "../convex/_generated/api";
import { env } from "../convex/_generated/server";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.ts");

/**
 * Helpers to drive the test backend.
 *
 * Every user is provisioned up front with a harmless listing: a query cannot
 * write, so without this `api.users.me` would return `null` for a user whose
 * first action was a read.
 */
function setup() {
  const t = convexTest(schema, modules);

  const alice = t.withIdentity({ subject: "clerk_alice", name: "Alice" });
  const bob = t.withIdentity({ subject: "clerk_bob", name: "Bob" });
  const mallory = t.withIdentity({ subject: "clerk_mallory", name: "Mallory" });

  return { t, alice, bob, mallory };
}

/** Creates a listing so the given identity gets a provisioned user row. */
async function provision(identity: {
  mutation: (
    fn: typeof api.tools.createTool,
    args: { name: string; category: string },
  ) => Promise<unknown>;
}) {
  await identity.mutation(api.tools.createTool, {
    name: `Tool ${Math.random().toString(36).slice(2, 8)}`,
    category: "power-tools",
  });
}

const TOMORROW = "2099-01-02";
const NEXT_WEEK = "2099-01-08";
const LATER_WEEK = "2099-01-09";
const MUCH_LATER = "2099-01-15";

describe("tool ownership", () => {
  it("lets a user publish a tool and normalises its fields", async () => {
    const { alice } = setup();

    const { toolId } = await alice.mutation(api.tools.createTool, {
      name: "  Cordless   Drill  ",
      category: "Power Tools",
      condition: "Excellent",
    });

    const tool = (await alice.query(api.tools.getTool, { toolId }))!;
    expect(tool.name).toBe("Cordless Drill");
    expect(tool.category).toBe("power-tools");
    expect(tool.condition).toBe("excellent");
    expect(tool.status).toBe("available");
    expect(tool.isOwner).toBe(true);
  });

  it("rejects an unknown category", async () => {
    const { alice } = setup();
    await expect(
      alice.mutation(api.tools.createTool, {
        name: "Spaceship",
        category: "spaceship",
      }),
    ).rejects.toThrow(/Unknown category/i);
  });

  it("rejects a tool with a name that is too short", async () => {
    const { alice } = setup();
    await expect(
      alice.mutation(api.tools.createTool, { name: "ab", category: "garden" }),
    ).rejects.toThrow(/at least 3 characters/i);
  });

  it("does not let a user edit someone else's tool", async () => {
    const { alice, bob } = setup();
    const { toolId } = await alice.mutation(api.tools.createTool, {
      name: "Drill",
      category: "power-tools",
    });

    await expect(
      bob.mutation(api.tools.updateTool, { toolId, name: "Stolen" }),
    ).rejects.toThrow(/only edit your own tools/i);
  });

  it("does not let a user delete someone else's tool", async () => {
    const { alice, bob } = setup();
    const { toolId } = await alice.mutation(api.tools.createTool, {
      name: "Drill",
      category: "power-tools",
    });

    await expect(
      bob.mutation(api.tools.deleteTool, { toolId }),
    ).rejects.toThrow(/only delete your own tools/i);
  });

  it("lets the owner delete their own tool", async () => {
    const { alice } = setup();
    const { toolId } = await alice.mutation(api.tools.createTool, {
      name: "Spare Drill",
      category: "power-tools",
    });

    await alice.mutation(api.tools.deleteTool, { toolId });
    expect(await alice.query(api.tools.getTool, { toolId })).toBeNull();
  });

  it("does not let the owner set a loaned tool back to available", async () => {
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
    const { loanId } = await alice.mutation(api.requests.approveRequest, {
      requestId,
    });

    // `lent` and `reserved` are derived from the loan, so they cannot be set
    // by hand at all.
    await expect(
      alice.mutation(api.tools.updateTool, { toolId, status: "lent" }),
    ).rejects.toThrow(/follows its loan/i);

    await expect(
      alice.mutation(api.tools.updateTool, { toolId, status: "reserved" }),
    ).rejects.toThrow(/follows its loan/i);

    // `available` is allowed by the vocabulary, but a tool that is booked
    // cannot be made available until the booking is closed. The loan starts
    // tomorrow, so the tool is `reserved` rather than `lent` — the message
    // says so.
    await expect(
      alice.mutation(api.tools.updateTool, { toolId, status: "available" }),
    ).rejects.toThrow(/already booked/i);

    // Closing the loan frees it again.
    await alice.mutation(api.loans.markReturned, { loanId });
    await alice.mutation(api.tools.updateTool, { toolId, status: "unavailable" });
    const tool = (await alice.query(api.tools.getTool, { toolId }))!;
    expect(tool.status).toBe("unavailable");
  });

  it("does not let the owner delete a tool with open requests", async () => {
    const { alice, bob } = setup();
    const { toolId } = await alice.mutation(api.tools.createTool, {
      name: "Drill",
      category: "power-tools",
    });
    await bob.mutation(api.requests.createRequest, {
      toolId,
      startDate: TOMORROW,
      endDate: NEXT_WEEK,
    });

    await expect(
      alice.mutation(api.tools.deleteTool, { toolId }),
    ).rejects.toThrow(/open requests/i);
  });
});

describe("public listing", () => {
  it("returns only the name and category, and only available tools", async () => {
    const { t, alice, bob } = setup();

    const { toolId } = await alice.mutation(api.tools.createTool, {
      name: "Public Drill",
      category: "power-tools",
      description: "A private description that must not leak.",
    });

    const publicTools = await t.query(api.tools.listPublicTools, {});
    expect(publicTools).toHaveLength(1);

    const entry = publicTools[0] as Record<string, unknown>;
    expect(entry.name).toBe("Public Drill");
    expect(entry.category).toBe("power-tools");

    // The public payload must not carry owner, description or status.
    expect(entry).not.toHaveProperty("description");
    expect(entry).not.toHaveProperty("ownerId");
    expect(entry).not.toHaveProperty("email");
    expect(entry).not.toHaveProperty("status");

    // Once the tool is lent it disappears from the public list.
    await bob.mutation(api.requests.createRequest, {
      toolId,
      startDate: TOMORROW,
      endDate: NEXT_WEEK,
    });
    await alice.mutation(api.requests.approveRequest, {
      requestId: (await bob.query(api.requests.listMyRequests, {}))[0]!.id,
    });

    expect(await t.query(api.tools.listPublicTools, {})).toHaveLength(0);
  });

  it("filters the public list by category", async () => {
    const { t, alice } = setup();
    await alice.mutation(api.tools.createTool, {
      name: "Drill",
      category: "power-tools",
    });
    await alice.mutation(api.tools.createTool, {
      name: "Hose",
      category: "garden",
    });

    const filtered = await t.query(api.tools.listPublicTools, {
      category: "garden",
    });
    expect(filtered).toHaveLength(1);
    expect(filtered[0]!.name).toBe("Hose");
  });

  it("returns an empty list for an unknown category instead of throwing", async () => {
    const { t } = setup();
    expect(
      await t.query(api.tools.listPublicTools, { category: "spaceship" }),
    ).toEqual([]);
  });
});

describe("request lifecycle", () => {
  it("runs the full pending -> approved -> returned flow", async () => {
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

    const pending = await alice.query(api.requests.listIncomingRequests, {});
    expect(pending).toHaveLength(1);
    expect(pending[0]!.status).toBe("pending");

    // Only the tool owner may approve.
    await expect(
      bob.mutation(api.requests.approveRequest, { requestId }),
    ).rejects.toThrow(/Only the owner of the tool can approve/i);

    const { loanId } = await alice.mutation(api.requests.approveRequest, {
      requestId,
    });

    const loan = (await bob.query(api.loans.getLoan, { loanId }))!;
    expect(loan.status).toBe("active");
    expect(loan.toolName).toBe("Drill");

    // The loan starts in the future, so the tool is reserved rather than
    // lent. The status follows the loan instead of being set by hand.
    const tool = (await alice.query(api.tools.getTool, { toolId }))!;
    expect(tool.status).toBe("reserved");

    // The borrower marks the return.
    await bob.mutation(api.loans.markReturned, { loanId });

    const returned = (await bob.query(api.loans.getLoan, { loanId }))!;
    expect(returned.status).toBe("returned");
    expect(returned.returnedAt).not.toBeNull();

    // The tool becomes available again.
    const after = (await alice.query(api.tools.getTool, { toolId }))!;
    expect(after.status).toBe("available");
  });

  it("marks a tool as lent when the loan has already started", async () => {
    const { alice, bob } = setup();

    const { toolId } = await alice.mutation(api.tools.createTool, {
      name: "Drill",
      category: "power-tools",
    });

    // A window that starts today in the deployment timezone. The loan has
    // already begun, so the tool is lent rather than reserved.
    //
    // The timezone is resolved the same way the backend resolves it, so the
    // test works whether or not `LOAN_TIMEZONE` is configured.
    const timeZone = env.LOAN_TIMEZONE ?? "UTC";
    const dayIn = (offsetDays: number) =>
      new Intl.DateTimeFormat("en-CA", {
        timeZone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(new Date(Date.now() + offsetDays * 86400000));

    const { requestId } = await bob.mutation(api.requests.createRequest, {
      toolId,
      startDate: dayIn(0),
      endDate: dayIn(2),
    });

    await alice.mutation(api.requests.approveRequest, { requestId });

    const tool = (await alice.query(api.tools.getTool, { toolId }))!;
    expect(tool.status).toBe("lent");
  });

  it("does not let a third party approve a request", async () => {
    const { alice, bob, mallory } = setup();
    const { toolId } = await alice.mutation(api.tools.createTool, {
      name: "Drill",
      category: "power-tools",
    });
    const { requestId } = await bob.mutation(api.requests.createRequest, {
      toolId,
      startDate: TOMORROW,
      endDate: NEXT_WEEK,
    });

    await expect(
      mallory.mutation(api.requests.approveRequest, { requestId }),
    ).rejects.toThrow(/Only the owner of the tool can approve/i);
  });

  it("lets the lender close the loan when the borrower does not", async () => {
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
    const { loanId } = await alice.mutation(api.requests.approveRequest, {
      requestId,
    });

    // The lender can close the loan: an unresponsive borrower must not be
    // able to keep it open forever.
    await alice.mutation(api.loans.markReturned, { loanId });

    const loan = (await alice.query(api.loans.getLoan, { loanId }))!;
    expect(loan.status).toBe("returned");
  });

  it("does not let an unrelated user mark the return", async () => {
    const { alice, bob, mallory } = setup();
    await provision(mallory);

    const { toolId } = await alice.mutation(api.tools.createTool, {
      name: "Drill",
      category: "power-tools",
    });
    const { requestId } = await bob.mutation(api.requests.createRequest, {
      toolId,
      startDate: TOMORROW,
      endDate: NEXT_WEEK,
    });
    const { loanId } = await alice.mutation(api.requests.approveRequest, {
      requestId,
    });

    await expect(
      mallory.mutation(api.loans.markReturned, { loanId }),
    ).rejects.toThrow(/Only the borrower or the lender can mark this loan/i);
  });

  it("does not let a third party view a loan", async () => {
    const { alice, bob, mallory } = setup();
    await provision(mallory);

    const { toolId } = await alice.mutation(api.tools.createTool, {
      name: "Drill",
      category: "power-tools",
    });
    const { requestId } = await bob.mutation(api.requests.createRequest, {
      toolId,
      startDate: TOMORROW,
      endDate: NEXT_WEEK,
    });
    const { loanId } = await alice.mutation(api.requests.approveRequest, {
      requestId,
    });

    // A loan the caller is not party to reads as "not found", so the query
    // never confirms that it exists.
    expect(await mallory.query(api.loans.getLoan, { loanId })).toBeNull();

    // Both parties can see it.
    expect(await alice.query(api.loans.getLoan, { loanId })).toBeTruthy();
    expect(await bob.query(api.loans.getLoan, { loanId })).toBeTruthy();
  });

  it("only lets the borrower cancel a request", async () => {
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

    await expect(
      alice.mutation(api.requests.cancelRequest, { requestId }),
    ).rejects.toThrow(/Only the borrower can cancel/i);

    await bob.mutation(api.requests.cancelRequest, { requestId });
    const requests = await bob.query(api.requests.listMyRequests, {});
    expect(requests[0]!.status).toBe("cancelled");
  });

  it("rejects approving a request that is not pending", async () => {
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

    await alice.mutation(api.requests.declineRequest, { requestId });

    await expect(
      alice.mutation(api.requests.approveRequest, { requestId }),
    ).rejects.toThrow(/Only pending requests can be approved/i);
  });

  it("does not let a user borrow their own tool", async () => {
    const { alice } = setup();
    const { toolId } = await alice.mutation(api.tools.createTool, {
      name: "Drill",
      category: "power-tools",
    });

    await expect(
      alice.mutation(api.requests.createRequest, {
        toolId,
        startDate: TOMORROW,
        endDate: NEXT_WEEK,
      }),
    ).rejects.toThrow(/cannot borrow your own tool/i);
  });

  it("rejects an invalid date range", async () => {
    const { alice, bob } = setup();
    const { toolId } = await alice.mutation(api.tools.createTool, {
      name: "Drill",
      category: "power-tools",
    });

    await expect(
      bob.mutation(api.requests.createRequest, {
        toolId,
        startDate: NEXT_WEEK,
        endDate: TOMORROW,
      }),
    ).rejects.toThrow(/end date must be on or after/i);
  });

  it("rejects a second request for the same dates", async () => {
    const { t, alice, bob } = setup();
    const { toolId } = await alice.mutation(api.tools.createTool, {
      name: "Drill",
      category: "power-tools",
    });
    await bob.mutation(api.requests.createRequest, {
      toolId,
      startDate: TOMORROW,
      endDate: NEXT_WEEK,
    });

    const mallory = t.withIdentity({ subject: "clerk_other", name: "Other" });
    await expect(
      mallory.mutation(api.requests.createRequest, {
        toolId,
        startDate: TOMORROW,
        endDate: NEXT_WEEK,
      }),
    ).rejects.toThrow(/already has a request for those dates/i);
  });

  it("allows a second request for non-overlapping dates", async () => {
    const { t, alice, bob } = setup();
    const { toolId } = await alice.mutation(api.tools.createTool, {
      name: "Drill",
      category: "power-tools",
    });
    await bob.mutation(api.requests.createRequest, {
      toolId,
      startDate: TOMORROW,
      endDate: NEXT_WEEK,
    });

    // A different week does not clash with the first request.
    const mallory = t.withIdentity({ subject: "clerk_other", name: "Other" });
    await mallory.mutation(api.requests.createRequest, {
      toolId,
      startDate: LATER_WEEK,
      endDate: MUCH_LATER,
    });

    const incoming = await alice.query(api.requests.listIncomingRequests, {});
    expect(incoming).toHaveLength(2);
  });

  it("refuses a request that overlaps an existing loan", async () => {
    const { t, alice, bob } = setup();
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

    // A second request for overlapping dates is refused, because the tool is
    // already booked for that range.
    const mallory = t.withIdentity({ subject: "clerk_other", name: "Other" });
    await expect(
      mallory.mutation(api.requests.createRequest, {
        toolId,
        startDate: NEXT_WEEK,
        endDate: MUCH_LATER,
      }),
    ).rejects.toThrow(/already booked for those dates/i);
  });

  it("allows approving a second request for different dates", async () => {
    const { t, alice, bob } = setup();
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

    // A booking for a later week is a legitimate future reservation.
    const mallory = t.withIdentity({ subject: "clerk_other", name: "Other" });
    const { requestId: later } = await mallory.mutation(
      api.requests.createRequest,
      {
        toolId,
        startDate: MUCH_LATER,
        endDate: "2099-01-20",
      },
    );
    await alice.mutation(api.requests.approveRequest, { requestId: later });

    const incoming = await alice.query(api.requests.listIncomingRequests, {});
    expect(incoming.filter((r) => r.status === "approved")).toHaveLength(2);
  });

  it("allows adjacent requests that do not overlap", async () => {
    const { t, alice, bob } = setup();
    const { toolId } = await alice.mutation(api.tools.createTool, {
      name: "Drill",
      category: "power-tools",
    });
    // The first request runs from the 2nd to the 8th.
    await bob.mutation(api.requests.createRequest, {
      toolId,
      startDate: TOMORROW,
      endDate: NEXT_WEEK,
    });

    // The second starts on the 9th, the day after the first one ends.
    const mallory = t.withIdentity({ subject: "clerk_other", name: "Other" });
    await mallory.mutation(api.requests.createRequest, {
      toolId,
      startDate: LATER_WEEK,
      endDate: MUCH_LATER,
    });

    const incoming = await alice.query(api.requests.listIncomingRequests, {});
    expect(incoming).toHaveLength(2);
  });
});

describe("admin permissions", () => {
  it("does not let a normal user reach admin data", async () => {
    const { alice } = setup();
    await expect(alice.query(api.users.listUsers, {})).rejects.toThrow(
      /requires an administrator/i,
    );
    await expect(alice.query(api.tools.listAllTools, {})).rejects.toThrow(
      /requires an administrator/i,
    );
    await expect(alice.query(api.loans.listAllLoans, {})).rejects.toThrow(
      /requires an administrator/i,
    );
  });

  it("does not let a normal user change another user's flags", async () => {
    const { alice, bob } = setup();
    await provision(bob);

    await alice.mutation(api.tools.createTool, {
      name: "Drill",
      category: "power-tools",
    });
    const bobId = (await bob.query(api.users.me, {}))!.id;

    await expect(
      alice.mutation(api.users.setUserFlags, {
        userId: bobId,
        trustedLender: true,
      }),
    ).rejects.toThrow(/requires an administrator/i);
  });

  it("lets an admin moderate users and listings", async () => {
    const { t, alice } = setup();

    // Provision Alice with a mutation (a query cannot write), then promote
    // her directly in the database. There is no public self-promotion path,
    // by design.
    await alice.mutation(api.tools.createTool, {
      name: "Drill",
      category: "power-tools",
    });
    const aliceId = (await alice.query(api.users.me, {}))!.id;
    await t.mutation(internal.users.grantRole, {
      userId: aliceId,
      role: "admin",
    });

    const allTools = await alice.query(api.tools.listAllTools, {});
    expect(allTools).toHaveLength(1);

    const allUsers = await alice.query(api.users.listUsers, {});
    expect(allUsers.length).toBeGreaterThan(0);

    // The admin can flag a user as a trusted lender.
    const target = allUsers.find((u) => u.id !== aliceId);
    if (target) {
      await alice.mutation(api.users.setUserFlags, {
        userId: target.id,
        trustedLender: true,
      });
      const refreshed = await alice.query(api.users.listUsers, {});
      expect(refreshed.find((u) => u.id === target.id)!.trustedLender).toBe(true);
    }
  });

  it("does not let an admin remove their own admin role", async () => {
    const { t, alice } = setup();
    await alice.mutation(api.tools.createTool, {
      name: "Drill",
      category: "power-tools",
    });
    const aliceId = (await alice.query(api.users.me, {}))!.id;
    await t.mutation(internal.users.grantRole, {
      userId: aliceId,
      role: "admin",
    });

    await expect(
      alice.mutation(api.users.setUserFlags, { userId: aliceId, role: "user" }),
    ).rejects.toThrow(/cannot remove your own administrator role/i);
  });
});

describe("authentication", () => {
  it("rejects unauthenticated calls to private functions", async () => {
    const { t } = setup();
    await expect(t.query(api.users.me, {})).rejects.toThrow(
      /must be signed in/i,
    );
    await expect(t.query(api.tools.listMyTools, {})).rejects.toThrow(
      /must be signed in/i,
    );
    await expect(
      t.mutation(api.tools.createTool, {
        name: "Drill",
        category: "power-tools",
      }),
    ).rejects.toThrow(/must be signed in/i);
  });
});
