import { v } from "convex/values";
import { internalAction, internalMutation, internalQuery } from "./_generated/server";
import { env } from "./_generated/server";
import { internal } from "./_generated/api";
import { recordActivity, listOverdueLoans, type AutomationEvent } from "./lib/events";
import { reminderIdempotencyKey, RuleError } from "./lib/rules";
import { signRaw, canonicalize } from "./lib/signing";

/**
 * Internal functions backing the n8n HTTP endpoints.
 *
 * They live in `internal.*` so that they cannot be called directly from the
 * client — only from `convex/http.ts`, after the shared-secret / HMAC check
 * has passed.
 */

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
        idempotencyKey: reminderIdempotencyKey(loan._id, now),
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

/**
 * Deliver an automation event to the n8n webhook.
 *
 * Runs as an action because `fetch` is only available in actions. The payload
 * is signed with HMAC-SHA256 and carries a timestamp so n8n can reject
 * replays.
 *
 * Delivery failures do **not** roll back the business transaction: the event
 * was queued from a mutation that already committed. A failure is instead
 * recorded as a failed activity row so it is visible in the dashboard.
 */
export const deliverEvent = internalAction({
  args: { event: v.any() },
  handler: async (ctx, args) => {
    const event = args.event as AutomationEvent;
    const webhookUrl = env.AUTOMATION_WEBHOOK_URL;

    // Without a webhook configured (local dev without n8n) there is nothing
    // to deliver. This is a no-op rather than an error.
    if (!webhookUrl) {
      return { delivered: false, reason: "no_webhook" };
    }

    // The signature is computed over the exact bytes we put on the wire.
    // The body is the canonical (sorted-key) JSON, and n8n verifies the
    // HMAC over those same raw bytes — never over a re-serialised object,
    // because key order and whitespace would change the digest.
    const body = canonicalize(event);
    const signature = await signRaw(body, env.AUTOMATION_SIGNING_SECRET);

    try {
      const response = await fetch(webhookUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-lendloop-signature": `sha256=${signature}`,
          "x-lendloop-timestamp": String(event.occurredAt),
          "x-lendloop-event-id": event.eventId,
        },
        body,
      });

      if (!response.ok) {
        throw new Error(`Webhook responded with ${response.status}`);
      }

      return { delivered: true, status: response.status };
    } catch (error) {
      console.error("automation delivery failed", event.eventId, error);

      await ctx.runMutation(internal.automation.recordAutomationActivity, {
        type: `${event.type}.delivery_failed`,
        status: "failed",
        idempotencyKey: `delivery:${event.eventId}`,
        loanId: event.loanId,
        requestId: event.requestId,
        eventId: event.eventId,
        detail: "Webhook delivery failed",
      });

      return { delivered: false, reason: "error" };
    }
  },
});
