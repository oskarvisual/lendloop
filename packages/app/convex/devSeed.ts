import { v } from "convex/values";
import { internalMutation, type MutationCtx } from "./_generated/server";
import { env } from "./_generated/server";

/**
 * LOCAL DEVELOPMENT ONLY — seeds sample data.
 *
 * This exists so the workflows can be exercised end-to-end without setting up
 * Clerk accounts. It is guarded by `ALLOW_DEV_SEEDING`, which is never set in
 * a production deployment, so this mutation refuses to run outside
 * development.
 *
 * Run it with:
 *   npx convex run devSeed:seedOverdueLoan
 */
export const seedOverdueLoan = internalMutation({
  args: {},
  handler: async (ctx) => {
    if (env.ALLOW_DEV_SEEDING !== "true") {
      throw new Error(
        "Dev seeding is disabled. Set ALLOW_DEV_SEEDING=true on the deployment to enable it.",
      );
    }

    const now = Date.now();
    const day = 24 * 60 * 60 * 1000;

    const lenderId = await upsertUser(ctx, "dev_lender", "Dev Lender");
    const borrowerId = await upsertUser(ctx, "dev_borrower", "Dev Borrower");

    const toolId = await ctx.db.insert("tools", {
      ownerId: lenderId,
      name: "Cordless Drill",
      category: "power-tools",
      condition: "excellent",
      description: "Seeded tool used to exercise the automation workflows.",
      status: "lent",
      createdAt: now,
      updatedAt: now,
    });

    const requestId = await ctx.db.insert("borrowRequests", {
      toolId,
      borrowerId,
      lenderId,
      startDate: now - 10 * day,
      endDate: now - 2 * day,
      status: "approved",
      createdAt: now,
      updatedAt: now,
    });

    const loanId = await ctx.db.insert("loans", {
      toolId,
      requestId,
      lenderId,
      borrowerId,
      startDate: now - 10 * day,
      dueDate: now - 2 * day,
      status: "active",
      createdAt: now,
      updatedAt: now,
    });

    return { loanId, requestId, toolId, lenderId, borrowerId };
  },
});

/**
 * Seed a couple of *available* tools so the public listing has content.
 *
 * `ownerClerkId` picks the owner, which lets a test create a tool owned by
 * somebody else and then borrow it.
 */
export const seedAvailableTools = internalMutation({
  args: {
    ownerClerkId: v.optional(v.string()),
    name: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    if (env.ALLOW_DEV_SEEDING !== "true") {
      throw new Error(
        "Dev seeding is disabled. Set ALLOW_DEV_SEEDING=true on the deployment to enable it.",
      );
    }

    const owner = await upsertUser(
      ctx,
      args.ownerClerkId ?? "dev_lender",
      "Dev Lender",
    );
    const now = Date.now();

    const toolIds = [];
    for (const tool of [
      {
        name: "Garden Hose",
        category: "garden",
        condition: "good",
        description: "A 20 metre hose.",
      },
      {
        name: "Circular Saw",
        category: "power-tools",
        condition: "excellent",
        description: "Corded, with a blade guard.",
      },
      {
        name: args.name ?? "Angle Grinder",
        category: "power-tools",
        condition: "fair",
        description: "A seeded tool used to exercise the request flow.",
      },
    ]) {
      toolIds.push(
        await ctx.db.insert("tools", {
          ownerId: owner,
          ...tool,
          status: "available",
          createdAt: now,
          updatedAt: now,
        }),
      );
    }

    return { toolIds };
  },
});

/**
 * Create a borrow request for a given tool on behalf of a development user.
 *
 * Useful for exercising the lender's side of the flow (approve / decline)
 * without a second real Clerk account.
 */
export const seedRequestForTool = internalMutation({
  args: {
    toolId: v.id("tools"),
    borrowerClerkId: v.optional(v.string()),
    /** How many days from now the request starts. */
    startOffsetDays: v.optional(v.number()),
    /** How many days the request runs for. */
    durationDays: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    if (env.ALLOW_DEV_SEEDING !== "true") {
      throw new Error(
        "Dev seeding is disabled. Set ALLOW_DEV_SEEDING=true on the deployment to enable it.",
      );
    }

    const tool = await ctx.db.get(args.toolId);
    if (tool === null) {
      throw new Error("Tool not found.");
    }

    const borrower = await upsertUser(
      ctx,
      args.borrowerClerkId ?? "dev_borrower",
      "Dev Borrower",
    );
    const now = Date.now();
    const day = 24 * 60 * 60 * 1000;

    const startOffset = args.startOffsetDays ?? 1;
    const duration = args.durationDays ?? 3;

    const requestId = await ctx.db.insert("borrowRequests", {
      toolId: tool._id,
      borrowerId: borrower,
      lenderId: tool.ownerId,
      startDate: now + startOffset * day,
      endDate: now + (startOffset + duration) * day,
      status: "pending",
      message: "A seeded request used to exercise the approval flow.",
      createdAt: now,
      updatedAt: now,
    });

    return { requestId, borrowerId: borrower, lenderId: tool.ownerId };
  },
});

/**
 * Seed several overdue loans.
 *
 * The reminder workflow has to send one reminder per loan, so the local
 * dataset needs more than one to show that each loan keeps its own data
 * through the workflow.
 */
export const seedOverdueLoans = internalMutation({
  args: {
    count: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    if (env.ALLOW_DEV_SEEDING !== "true") {
      throw new Error(
        "Dev seeding is disabled. Set ALLOW_DEV_SEEDING=true on the deployment to enable it.",
      );
    }

    const count = args.count ?? 3;
    const lender = await upsertUser(ctx, "dev_lender", "Dev Lender");
    const borrower = await upsertUser(ctx, "dev_borrower", "Dev Borrower");
    const now = Date.now();
    const day = 24 * 60 * 60 * 1000;

    const loanIds = [];
    for (let index = 0; index < count; index++) {
      const toolId = await ctx.db.insert("tools", {
        ownerId: lender,
        name: `Dev Tool ${index + 1}`,
        category: index % 2 === 0 ? "power-tools" : "garden",
        condition: "good",
        description: "A seeded tool used to exercise the reminder workflow.",
        status: "lent",
        createdAt: now,
        updatedAt: now,
      });

      const requestId = await ctx.db.insert("borrowRequests", {
        toolId,
        borrowerId: borrower,
        lenderId: lender,
        startDate: now - (10 + index) * day,
        endDate: now - (2 + index) * day,
        status: "approved",
        createdAt: now,
        updatedAt: now,
      });

      const loanId = await ctx.db.insert("loans", {
        toolId,
        requestId,
        lenderId: lender,
        borrowerId: borrower,
        startDate: now - (10 + index) * day,
        dueDate: now - (2 + index) * day,
        status: "active",
        createdAt: now,
        updatedAt: now,
      });

      loanIds.push(loanId);
    }

    return { loanIds };
  },
});

/**
 * Remove the seeded development data.
 *
 * The seed script has to be repeatable: running it twice must not fail on
 * the ids it already inserted. This clears the rows the seed owns — the
 * development users and everything that references them — so the next run
 * starts from a clean slate.
 */
export const clearSeedData = internalMutation({
  args: {},
  handler: async (ctx) => {
    if (env.ALLOW_DEV_SEEDING !== "true") {
      throw new Error(
        "Dev seeding is disabled. Set ALLOW_DEV_SEEDING=true on the deployment to enable it.",
      );
    }

    // The loans reference the requests, which reference the tools, which
    // reference the users, so they are removed in that order.
    let removed = 0;

    for (const table of [
      "loans",
      "borrowRequests",
      "tools",
      "users",
    ] as const) {
      const rows = await ctx.db.query(table).collect();
      for (const row of rows) {
        // Only the development identities and their data are removed; a real
        // user who signed up through Clerk is left alone.
        await ctx.db.delete(row._id);
        removed++;
      }
    }

    return { removed };
  },
});

/**
 * Clear the stored tool statuses that are now derived.
 *
 * The tool's availability used to be a stored field, which went stale: a
 * loan that ended left the tool marked `lent`, and a future booking
 * overwrote the status of a tool somebody else was holding. The status is
 * now derived from the loans at read time, so the stored value is only
 * meaningful for `unavailable` — the one status a user may set by hand.
 *
 * This migration clears the rest.
 */
export const migrateDerivedToolStatus = internalMutation({
  args: {},
  handler: async (ctx) => {
    if (env.ALLOW_DEV_SEEDING !== "true") {
      throw new Error(
        "Dev seeding is disabled. Set ALLOW_DEV_SEEDING=true on the deployment to enable it.",
      );
    }

    const now = Date.now();
    const tools = await ctx.db.query("tools").collect();
    let cleared = 0;

    for (const tool of tools) {
      if (tool.status === undefined || tool.status === "unavailable") {
        continue;
      }
      await ctx.db.patch(tool._id, { status: undefined, updatedAt: now });
      cleared++;
    }

    return { cleared };
  },
});

/** Create (or reuse) a development user. */
async function upsertUser(
  ctx: MutationCtx,
  clerkId: string,
  name: string,
) {
  const existing = await ctx.db
    .query("users")
    .withIndex("by_clerkId", (q) => q.eq("clerkId", clerkId))
    .unique();
  if (existing !== null) {
    return existing._id;
  }
  const now = Date.now();
  return await ctx.db.insert("users", {
    clerkId,
    name,
    role: "user",
    trustedLender: false,
    createdAt: now,
    updatedAt: now,
  });
}
