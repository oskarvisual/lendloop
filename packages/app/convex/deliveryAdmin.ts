import { v } from "convex/values";
import { mutation } from "./_generated/server";
import { internal } from "./_generated/api";
import { requireAdmin } from "./lib/auth";
import { RuleError } from "./lib/rules";

/**
 * Requeue a delivery that gave up.
 *
 * ## Why this is an explicit operation
 *
 * A claim that exhausts its attempts moves to the terminal `failed` state,
 * so the sweeper stops re-driving it. That is the right default: an event
 * that has failed three times usually needs a human to look at it, not an
 * infinite retry loop.
 *
 * But "usually needs a human" is not "can never be retried". Sometimes the
 * webhook was misconfigured for an hour and the event is still worth
 * sending. Re-running the delivery by hand is not enough: `claimDelivery`
 * refuses a `failed` claim, so re-sending the same payload does nothing.
 * That is deliberate — an ordinary retry must not be able to reopen a
 * terminal state — but it means recovery needs its own operation.
 *
 * This is that operation. It is **admin-only**: reopening a terminal state
 * is a deliberate act, not something the delivery pipeline may do on its
 * own.
 *
 * ## What it does
 *
 * It moves the claim back to `released` and schedules a fresh attempt, in
 * one mutation. The attempt number keeps counting up, so the backoff grows
 * rather than resetting — a requeued event that fails again is visibly
 * further along than before.
 *
 * The event id is unchanged, so the operation stays deduplicated: if the
 * notification already went out and only the *response* was lost, the
 * requeued attempt returns the stored result instead of notifying again.
 */
export const requeueFailedDelivery = mutation({
  args: {
    eventId: v.string(),
    /** Optional override for how long to wait before the next attempt. */
    delayMs: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    await requireAdmin(ctx);

    const existing = await ctx.db
      .query("deliveryClaims")
      .withIndex("by_eventId", (q) => q.eq("eventId", args.eventId))
      .unique();

    if (existing === null) {
      throw new RuleError(
        "not_found",
        "No delivery claim for that event id.",
      );
    }

    if (existing.state === "delivered") {
      throw new RuleError(
        "already_delivered",
        "That event was delivered. It cannot be requeued.",
      );
    }

    if (existing.state !== "failed") {
      throw new RuleError(
        "not_failed",
        "That event has not given up. Only a failed delivery can be requeued.",
      );
    }

    if (existing.event === undefined || existing.event === null) {
      throw new RuleError(
        "no_payload",
        "That claim has no event payload, so it cannot be requeued.",
      );
    }

    const now = Date.now();

    await ctx.db.patch(existing._id, {
      state: "released",
      completedAt: undefined,
      gaveUpAt: undefined,
      expiresAt: now,
      updatedAt: now,
    });

    await ctx.scheduler.runAfter(
      args.delayMs ?? 0,
      internal.deliveryAttempt.runAttempt,
      {
        event: existing.event,
        attempt: (existing.attempt ?? 0) + 1,
      },
    );

    return {
      ok: true,
      eventId: args.eventId,
      attempt: (existing.attempt ?? 0) + 1,
    };
  },
});
