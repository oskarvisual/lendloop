import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { requireUser, requireUserForRead, requireUserForList, requireAdminForRead, isAdmin } from "./lib/auth";
import { RuleError, assertRule } from "./lib/rules";
import { toolNameMap } from "./lib/toolNames";
import { emitEvent } from "./lib/events";

/** Loans where the signed-in user is the borrower. */
export const listMyLoans = query({
  args: {},
  handler: async (ctx) => {
    const user = await requireUserForList(ctx);
    if (user === null) {
      return [];
    }
    const loans = await ctx.db
      .query("loans")
      .withIndex("by_borrower", (q) => q.eq("borrowerId", user._id))
      .collect();

    const names = await toolNameMap(ctx, loans.map((l) => l.toolId));

    return loans
      .map((loan) => ({
        id: loan._id,
        toolId: loan.toolId,
        toolName: names.get(loan.toolId) ?? "Unknown tool",
        requestId: loan.requestId,
        lenderId: loan.lenderId,
        borrowerId: loan.borrowerId,
        startDate: loan.startDate,
        dueDate: loan.dueDate,
        returnedAt: loan.returnedAt ?? null,
        status: loan.status,
        lastReminderAt: loan.lastReminderAt ?? null,
        createdAt: loan.createdAt,
      }))
      .sort((a, b) => (a.dueDate ?? 0) - (b.dueDate ?? 0));
  },
});

/**
 * A single loan with its automation activity trail.
 *
 * Returns `null` when the loan does not exist *or* the caller is not one of
 * the two parties. Distinguishing the two cases would leak the existence of
 * loans the caller has no business seeing, and a "not found" answer is the
 * right response either way.
 */
export const getLoan = query({
  args: { loanId: v.id("loans") },
  handler: async (ctx, args) => {
    const user = await requireUserForRead(ctx);
    if (user === null) {
      return null;
    }
    const loan = await ctx.db.get(args.loanId);
    if (loan === null) {
      return null;
    }
    if (
      !isAdmin(user) &&
      user._id !== loan.lenderId &&
      user._id !== loan.borrowerId
    ) {
      return null;
    }

    const tool = await ctx.db.get(loan.toolId);
    const activity = await ctx.db
      .query("automationActivity")
      .withIndex("by_loan", (q) => q.eq("loanId", args.loanId))
      .collect();

    return {
      id: loan._id,
      toolId: loan.toolId,
      toolName: tool?.name ?? "Unknown tool",
      requestId: loan.requestId,
      lenderId: loan.lenderId,
      borrowerId: loan.borrowerId,
      startDate: loan.startDate,
      dueDate: loan.dueDate,
      returnedAt: loan.returnedAt ?? null,
      status: loan.status,
      lastReminderAt: loan.lastReminderAt ?? null,
      createdAt: loan.createdAt,
      activity: activity
        .map((a) => ({
          id: a._id,
          type: a.type,
          status: a.status,
          detail: a.detail ?? null,
          createdAt: a.createdAt,
          updatedAt: a.updatedAt,
        }))
        .sort((a, b) => b.createdAt - a.createdAt),
    };
  },
});

/**
 * Mark a loan as returned.
 *
 * Business rule: either **party** can close the loan. The borrower marks it
 * when they hand the tool back; the lender can also close it when the tool
 * comes back to them but the borrower never marks it — otherwise an
 * unresponsive borrower would keep the loan open forever.
 *
 * Admins may also mark it on behalf of a party, for moderation.
 */
export const markReturned = mutation({
  args: { loanId: v.id("loans") },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    const loan = await ctx.db.get(args.loanId);
    if (loan === null) {
      throw new RuleError("not_found", "Loan not found.");
    }
    assertRule(
      isAdmin(user) ||
        user._id === loan.borrowerId ||
        user._id === loan.lenderId,
      "forbidden",
      "Only the borrower or the lender can mark this loan as returned.",
    );
    assertRule(
      loan.status === "active" || loan.status === "overdue",
      "invalid_transition",
      "Only an active loan can be returned.",
    );

    const now = Date.now();

    await ctx.db.patch(args.loanId, {
      status: "returned",
      returnedAt: now,
      updatedAt: now,
    });

    await ctx.db.patch(loan.requestId, {
      status: "returned",
      updatedAt: now,
    });

    // The request changed state, so it is notified like every other
    // transition. The recipient is the **lender**: the tool is coming back
    // to them. When either party closes the loan, the other one is told.
    const tool = await ctx.db.get(loan.toolId);
    const closedByBorrower = user._id === loan.borrowerId;

    await emitEvent(ctx, {
      type: "request.returned",
      requestId: loan.requestId,
      loanId: args.loanId,
      // The lender is told when the borrower hands the tool back; the
      // borrower is told when the lender closes the loan on their behalf.
      recipientId: closedByBorrower ? loan.lenderId : loan.borrowerId,
      actorId: user._id,
      toolName: tool?.name,
      startDate: loan.startDate,
      dueDate: loan.dueDate,
    });

    // The tool's status is **derived** from its loans at read time, so
    // there is nothing to recalculate here. A tool with another active loan
    // stays `lent`; one with only a future booking stays `reserved`; one
    // with no loans becomes `available`. Deriving it means none of those
    // cases can be forgotten.
    //
    // See `lib/toolStatus.ts`.

    return { ok: true };
  },
});

/**
 * Admin-only list of every loan in the system.
 */
export const listAllLoans = query({
  args: {},
  handler: async (ctx) => {
    await requireAdminForRead(ctx);
    const loans = await ctx.db.query("loans").collect();
    const names = await toolNameMap(ctx, loans.map((l) => l.toolId));
    return loans
      .map((loan) => ({
        id: loan._id,
        toolId: loan.toolId,
        toolName: names.get(loan.toolId) ?? "Unknown tool",
        borrowerId: loan.borrowerId,
        lenderId: loan.lenderId,
        startDate: loan.startDate,
        dueDate: loan.dueDate,
        returnedAt: loan.returnedAt ?? null,
        status: loan.status,
        createdAt: loan.createdAt,
      }))
      .sort((a, b) => b.createdAt - a.createdAt);
  },
});
