import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import { recordActivity } from "./lib/events";
import { RuleError } from "./lib/rules";

/**
 * Run an automation operation **and** record its result atomically.
 *
 * The effect and the result row are written in the same transaction, so:
 *
 *  - if the process dies before the transaction commits, neither happened and
 *    a retry runs the operation;
 *  - if it committed, the result is there and a retry returns it without
 *    repeating the effect.
 *
 * That is what makes a lost HTTP response recoverable: the caller repeats the
 * request and gets the original result back.
 *
 * The `idempotencyKey` is also what the *effect* is keyed on. The activity
 * row is looked up by that key, so even a caller that bypasses this path
 * cannot create a second row for the same operation.
 */
export const runActivityOperation = internalMutation({
  args: {
    type: v.string(),
    status: v.union(v.literal("pending"), v.literal("success"), v.literal("failed")),
    idempotencyKey: v.string(),
    loanId: v.optional(v.string()),
    requestId: v.optional(v.string()),
    eventId: v.optional(v.string()),
    detail: v.optional(v.string()),
    expiresAt: v.number(),
  },
  handler: async (ctx, args) => {
    // Ids are normalised against the right table, so a malformed or foreign id
    // is rejected instead of silently pointing at the wrong document.
    const loanId = args.loanId
      ? ctx.db.normalizeId("loans", args.loanId)
      : null;
    const requestId = args.requestId
      ? ctx.db.normalizeId("borrowRequests", args.requestId)
      : null;

    if (args.loanId !== undefined && loanId === null) {
      throw new RuleError("invalid_loan_id", "Unknown loan id.");
    }
    if (args.requestId !== undefined && requestId === null) {
      throw new RuleError("invalid_request_id", "Unknown request id.");
    }

    // The operation already completed: return its result unchanged.
    const existing = await ctx.db
      .query("operationResults")
      .withIndex("by_idempotencyKey", (q) =>
        q.eq("idempotencyKey", args.idempotencyKey),
      )
      .unique();

    if (existing !== null) {
      return {
        replayed: true,
        status: existing.status,
        response: existing.response,
      };
    }

    // Perform the effect.
    const recorded = await recordActivity(ctx, {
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

    const body = {
      ok: true,
      activityId: recorded.activityId,
      duplicated: recorded.duplicated,
    };

    // Record the result in the same transaction as the effect.
    await ctx.db.insert("operationResults", {
      idempotencyKey: args.idempotencyKey,
      eventId: args.eventId,
      status: 200,
      response: JSON.stringify(body),
      expiresAt: args.expiresAt,
      createdAt: Date.now(),
    });

    return { replayed: false, status: 200, response: JSON.stringify(body) };
  },
});

/**
 * Deliver a notification and record that it was delivered, atomically.
 *
 * In this reference implementation the "delivery" is a mock: the message is
 * logged rather than sent to a provider. The shape is what matters — the
 * record and the effect are written in one transaction, so a repeat returns
 * the stored result instead of delivering again.
 *
 * With a real provider, the call to the provider happens *before* this
 * mutation and the provider's idempotency key is the `idempotencyKey`. There
 * is then a window between "the provider accepted it" and "the result was
 * recorded": a crash in that window means the retry sends again, and only the
 * provider's own idempotency can prevent a duplicate. See the README.
 */
export const runNotificationOperation = internalMutation({
  args: {
    type: v.string(),
    recipientId: v.string(),
    eventId: v.string(),
    message: v.optional(v.string()),
    idempotencyKey: v.string(),
    expiresAt: v.number(),
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("operationResults")
      .withIndex("by_idempotencyKey", (q) =>
        q.eq("idempotencyKey", args.idempotencyKey),
      )
      .unique();

    if (existing !== null) {
      // Already delivered. Return the original result.
      return {
        replayed: true,
        status: existing.status,
        response: existing.response,
      };
    }

    // The mock delivery. A real provider would be called here, with
    // `args.idempotencyKey` as its idempotency key.
    console.log("[automation] notify", {
      type: args.type,
      recipientId: args.recipientId,
      eventId: args.eventId,
    });

    const body = { ok: true, delivered: true, channel: "mock" };

    await ctx.db.insert("operationResults", {
      idempotencyKey: args.idempotencyKey,
      eventId: args.eventId,
      status: 200,
      response: JSON.stringify(body),
      expiresAt: args.expiresAt,
      createdAt: Date.now(),
    });

    return { replayed: false, status: 200, response: JSON.stringify(body) };
  },
});

/**
 * Remove results whose replay-protection window has passed.
 */
export const pruneOperationResults = internalMutation({
  args: { now: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now();
    const stale = await ctx.db
      .query("operationResults")
      .withIndex("by_expiresAt", (q) => q.lt("expiresAt", now))
      .collect();
    for (const row of stale) {
      await ctx.db.delete(row._id);
    }
    return { pruned: stale.length };
  },
});
