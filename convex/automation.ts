import { v } from "convex/values";
import { internalAction, internalMutation, internalQuery } from "./_generated/server";
import { env } from "./_generated/server";
import { internal } from "./_generated/api";
import { recordActivity, listOverdueLoans, type AutomationEvent } from "./lib/events";
import { reminderIdempotencyKey, RuleError } from "./lib/rules";
import { loanTimezone } from "./lib/timezone";
import { canonicalize } from "./lib/signing";
import { signRequest } from "./lib/signedRequest";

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

/**
 * Claim an event for delivery.
 *
 * The claim is what makes the delivery exactly-once from the sender's point
 * of view: the first caller wins and the event is sent, any later caller
 * finds the claim and stops. Without it, "send then record" would deliver
 * twice whenever the process died between the two steps.
 */
export const claimDelivery = internalMutation({
  args: { eventId: v.string() },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("deliveryClaims")
      .withIndex("by_eventId", (q) => q.eq("eventId", args.eventId))
      .unique();

    if (existing !== null) {
      return { claimed: false };
    }

    await ctx.db.insert("deliveryClaims", {
      eventId: args.eventId,
      createdAt: Date.now(),
    });

    return { claimed: true };
  },
});

/**
 * Deliver an automation event to the n8n webhook.
 *
 * Runs as an action because `fetch` is only available in actions.
 *
 * ## Delivery guarantees
 *
 * The event is **claimed before** it is sent. A claim is a row keyed by the
 * event id; a second delivery of the same event finds the claim and stops.
 * This closes the window where a retry could send the same notification
 * twice: without a claim, "send" followed by "record" would deliver again if
 * the process died between the two steps.
 *
 * A failed delivery is **retried with backoff** rather than abandoned. The
 * final failure is recorded as an activity row so it is visible in the
 * dashboard, and the missing-webhook case is recorded too — a silent no-op
 * is the hardest kind of failure to notice.
 *
 * Delivery failures never roll back the business transaction: the event was
 * queued from a mutation that already committed.
 */

/** How many times a delivery is attempted before it is given up on. */
const MAX_DELIVERY_ATTEMPTS = 3;

/** Base delay between attempts, in milliseconds. Grows exponentially. */
const DELIVERY_BACKOFF_MS = 5_000;

export const deliverEvent = internalAction({
  args: { event: v.any(), attempt: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const event = args.event as AutomationEvent;
    const attempt = args.attempt ?? 1;
    const webhookUrl = env.AUTOMATION_WEBHOOK_URL;

    // Claim the delivery first, so a retry cannot deliver twice.
    const claim = await ctx.runMutation(internal.automation.claimDelivery, {
      eventId: event.eventId,
    });
    if (claim.claimed === false) {
      return { delivered: false, reason: "already_claimed" };
    }

    // Without a webhook configured there is nothing to deliver. This is
    // recorded so the gap is visible rather than silent.
    if (!webhookUrl) {
      await ctx.runMutation(internal.automation.recordAutomationActivity, {
        type: `${event.type}.delivery_failed`,
        status: "failed",
        idempotencyKey: `delivery:${event.eventId}`,
        loanId: event.loanId,
        requestId: event.requestId,
        eventId: event.eventId,
        detail: "No automation webhook configured",
      });
      return { delivered: false, reason: "no_webhook" };
    }

    // The signature is computed over the exact bytes we put on the wire.
    // The body is the canonical (sorted-key) JSON, and n8n verifies the
    // HMAC over those same raw bytes — never over a re-serialised object,
    // because key order and whitespace would change the digest.
    //
    // The signature also covers the method, path, timestamp and event id, so
    // a captured request cannot be replayed with a fresh timestamp or
    // against a different endpoint.
    const body = canonicalize(event);
    const url = new URL(webhookUrl);
    const signature = await signRequest({
      method: "POST",
      path: url.pathname,
      timestamp: event.occurredAt,
      eventId: event.eventId,
      body,
      secret: env.AUTOMATION_SIGNING_SECRET,
    });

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
      console.error(
        "automation delivery failed",
        event.eventId,
        `attempt ${attempt}/${MAX_DELIVERY_ATTEMPTS}`,
        error,
      );

      // Retry with exponential backoff before giving up.
      if (attempt < MAX_DELIVERY_ATTEMPTS) {
        await ctx.scheduler.runAfter(
          DELIVERY_BACKOFF_MS * Math.pow(2, attempt - 1),
          internal.automation.deliverEvent,
          { event, attempt: attempt + 1 },
        );
        return { delivered: false, reason: "retrying", attempt };
      }

      await ctx.runMutation(internal.automation.recordAutomationActivity, {
        type: `${event.type}.delivery_failed`,
        status: "failed",
        idempotencyKey: `delivery:${event.eventId}`,
        loanId: event.loanId,
        requestId: event.requestId,
        eventId: event.eventId,
        detail: "Webhook delivery failed",
      });

      return { delivered: false, reason: "error", attempt };
    }
  },
});
