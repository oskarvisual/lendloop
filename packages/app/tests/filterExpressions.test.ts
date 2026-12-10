import { describe, expect, it } from "vitest";
import { convexTest } from "convex-test";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.ts");

/**
 * Convex filter expressions are **not** JavaScript booleans.
 *
 * `Expression` is a plain object, so `exprA && exprB` evaluates to `exprB` —
 * a truthy object, not a predicate. The result is that the first condition
 * is silently dropped from the filter.
 *
 * The correct API is `q.and(...)`.
 */
describe("Convex filter expressions", () => {
  it("&& between two expressions returns the second one, not a conjunction", async () => {
    const t = convexTest(schema, modules);

    // A loan that starts well after the range we are checking, so it does
    // NOT overlap — but it does satisfy `dueDate >= start`.
    const toolId = await t.run(async (ctx) => {
      const owner = await ctx.db.insert("users", {
        clerkId: "owner",
        createdAt: 1,
        updatedAt: 1,
      });
      const borrower = await ctx.db.insert("users", {
        clerkId: "borrower",
        createdAt: 1,
        updatedAt: 1,
      });
      const tool = await ctx.db.insert("tools", {
        ownerId: owner,
        name: "Drill",
        category: "power-tools",
        createdAt: 1,
        updatedAt: 1,
      });
      const request = await ctx.db.insert("borrowRequests", {
        toolId: tool,
        borrowerId: borrower,
        lenderId: owner,
        startDate: 1_000_000,
        endDate: 2_000_000,
        status: "approved",
        createdAt: 1,
        updatedAt: 1,
      });
      await ctx.db.insert("loans", {
        toolId: tool,
        requestId: request,
        lenderId: owner,
        borrowerId: borrower,
        // Starts long after the range we check against.
        startDate: 9_000_000,
        dueDate: 10_000_000,
        status: "active",
        createdAt: 1,
        updatedAt: 1,
      });
      return tool;
    });

    const range = { startDate: 1_000_000, endDate: 2_000_000 };

    // The broken form: `&&` between two expressions. The first condition
    // (`startDate <= endDate`) is dropped, so the loan *matches* even though
    // it does not overlap.
    const broken = await t.run(async (ctx) => {
      return ctx.db
        .query("loans")
        .withIndex("by_tool", (q) => q.eq("toolId", toolId))
        .filter((q) => q.eq(q.field("status"), "active"))
        .filter(
          (q) =>
            q.lte(q.field("startDate"), range.endDate) &&
            q.gte(q.field("dueDate"), range.startDate),
        )
        .first();
    });
    expect(broken).not.toBeNull();

    // The correct form: `q.and(...)`. The loan does not overlap, so it is
    // filtered out.
    const correct = await t.run(async (ctx) => {
      return ctx.db
        .query("loans")
        .withIndex("by_tool", (q) => q.eq("toolId", toolId))
        .filter((q) => q.eq(q.field("status"), "active"))
        .filter(
          (q) =>
            q.and(
              q.lte(q.field("startDate"), range.endDate),
              q.gte(q.field("dueDate"), range.startDate),
            ),
        )
        .first();
    });
    expect(correct).toBeNull();
  });
});
