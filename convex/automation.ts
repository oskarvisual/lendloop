import { v } from "convex/values";
import { internalMutation, internalQuery } from "./_generated/server";
import { recordActivity, listOverdueLoans } from "./lib/events";
import { reminderIdempotencyKey, RuleError } from "./lib/rules";
import { loanTimezone } from "./lib/timezone";

/** Loans whose due date has passed and that have not been returned. */
export const listOverdue = internalQuery({
  args: { now: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now();
    const loans = await listOverdueLoans(ctx, now);

    const results = [] as Array<{
      loanId: string;
      borrowerId: string;
      dueDate: number;
      toolName: string;
      idempotencyKey: string;
    }>;

    for (const loan of loans) {
      const tool = await ctx.db.get(loan.toolId);
      results.push({
        loanId: loan._id,
        borrowerId: loan.borrowerId,
        dueDate: loan.dueDate,
        toolName: tool?.name ?? "Item",
        idempotencyKey: reminderIdempotencyKey(loan._id, now, loanTimezone()),
      });
    }

    return { loans: results, generatedAt: now };
  },
});

/**
 * Record the outcome of an automation run.
 *
 * The `idempotencyKey` is unique: replaying the same key updates the existing
 * activity row instead of creating a duplicate.
 *
 * Ids arrive as plain strings from the HTTP layer. They are normalised
 * against the right table here, so a malformed or foreign id is rejected
 * instead of silently pointing at the wrong document.
 */
export const recordAutomationActivity = internalMutation({
  args: {
    type: v.string(),
    status: v.union(v.literal("pending"), v.literal("success"), v.literal("failed")),
    idempotencyKey: v.string(),
    loanId: v.optional(v.string()),
    requestId: v.optional(v.string()),
    eventId: v.optional(v.string()),
    detail: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const loanId = args.loanId
      ? ctx.db.normalizeId("loans", args.loanId)
      : null;
    const requestId = args.requestId
      ? ctx.db.normalizeId("borrowRequests", args.requestId)
      : null;

    // An id that does not resolve to a real document is dropped rather than
    // stored: a dangling reference would be worse than no reference.
    if (args.loanId !== undefined && loanId === null) {
      throw new RuleError("invalid_loan_id", "Unknown loan id.");
    }
    if (args.requestId !== undefined && requestId === null) {
      throw new RuleError("invalid_request_id", "Unknown request id.");
    }

    const result = await recordActivity(ctx, {
      type: args.type,
      status: args.status,
      idempotencyKey: args.idempotencyKey,
      loanId: loanId ?? undefined,
      requestId: requestId ?? undefined,
      eventId: args.eventId,
      detail: args.detail?.slice(0, 300),
    });

    // When the activity records a successful reminder, also stamp the loan so
    // the dashboard can show "Reminder sent 2 days ago".
    if (
      loanId !== null &&
      args.type === "loan.reminder_sent" &&
      args.status === "success"
    ) {
      await ctx.db.patch(loanId, {
        lastReminderAt: Date.now(),
        updatedAt: Date.now(),
      });
    }

    return { activityId: result.activityId, duplicated: result.duplicated };
  },
});
