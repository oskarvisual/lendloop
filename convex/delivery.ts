import { v } from "convex/values";
import { internalAction } from "./_generated/server";
import { env } from "./_generated/server";
import { internal } from "./_generated/api";
import { canonicalize } from "./lib/signing";
import { signRequest } from "./lib/signedRequest";
import type { AutomationEvent } from "./lib/events";

/** How many times a delivery is attempted before it is given up on. */
const MAX_DELIVERY_ATTEMPTS = 3;

/** Base delay between attempts, in milliseconds. Grows exponentially. */
const DELIVERY_BACKOFF_MS = 5_000;

/**
 * Deliver an automation event to the n8n webhook.
 *
 * Runs as an action because `fetch` is only available in actions.
 *
 * ## What is guaranteed
 *
 * - **At least once.** A failed delivery is retried with exponential
 *   backoff. The lease is released *before* the retry is scheduled, so a
 *   crash between the two does not strand the event: the lease is free, and
 *   the next attempt can pick it up.
 * - **Not lost.** A delivery that exhausts its attempts is recorded as a
 *   failed activity, so it is visible in the dashboard and can be recovered.
 *
 * ## What is *not* guaranteed
 *
 * - **Not exactly once.** The claim prevents two Convex attempts from
 *   delivering the same event at the same time, but it cannot prevent n8n
 *   from processing a webhook whose HTTP response was lost: n8n may have
 *   processed the event while Convex saw a failure and retried.
 *
 *   The receiver has to close that gap. The Convex endpoints are idempotent
 *   per operation (the idempotency key in the body), so n8n's write-back is
 *   safe to repeat. For the *notification* itself, use a provider that
 *   accepts an idempotency key and pass the event id through; then a
 *   duplicate delivery is a no-op at the provider.
 *
 * - Each attempt uses a **fresh signature timestamp**, so the replay window
 *   applies per attempt. The logical `eventId` is kept unchanged, so the
 *   operation stays deduplicated across attempts.
 *
 * ## Recovery
 *
 * A failed delivery is recorded as `<type>.delivery_failed`. To recover it,
 * schedule `deliverEvent` again with the same event payload: the lease is
 * `released`, so the new attempt claims it and delivers.
 */
/**
 * The result of one delivery attempt.
 *
 * The explicit annotation matters: without it TypeScript has to infer the
 * return type, and because the action schedules a retry through the generated
 * `internal` namespace, inference becomes circular.
 */
type DeliveryOutcome = {
  delivered: boolean;
  reason?: string;
  state?: string;
  attempt?: number;
  status?: number;
};

export const deliverEvent = internalAction({
  args: { event: v.any(), attempt: v.optional(v.number()) },
  handler: async (
    ctx,
    args,
  ): Promise<DeliveryOutcome> => {
    const event = args.event as AutomationEvent;
    const attempt = args.attempt ?? 1;
    const webhookUrl = env.AUTOMATION_WEBHOOK_URL;

    // Every attempt gets its own lease token, so a late-running attempt
    // cannot release or complete a lease that a newer attempt now owns.
    const leaseToken = `${event.eventId}:${attempt}:${Date.now()}`;

    const claim = (await ctx.runMutation(
      internal.deliveryClaims.claimDelivery,
      {
        eventId: event.eventId,
        attempt,
        leaseToken,
      },
    )) as { claimed: boolean; state?: string };
    if (claim.claimed === false) {
      // Already delivered, or another attempt holds a live lease.
      return { delivered: false, reason: "not_claimed", state: claim.state };
    }

    // Without a webhook configured there is nothing to deliver. This is
    // recorded so the gap is visible rather than silent. The lease is
    // released, so configuring the URL later lets a fresh attempt succeed.
    if (!webhookUrl) {
      await ctx.runMutation(internal.deliveryClaims.completeDelivery, {
        eventId: event.eventId,
        leaseToken,
        state: "released",
      });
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
    // because key order or whitespace would change the digest.
    //
    // The signature also covers the method, path, timestamp and event id, so
    // a captured request cannot be replayed with a fresh timestamp or
    // against a different endpoint.
    //
    // The timestamp is **this attempt's** timestamp, not the event's
    // creation time: a retry after a long outage would otherwise be outside
    // the replay window and rejected by the receiver.
    const body = canonicalize(event);
    const url = new URL(webhookUrl);
    const signatureTimestamp = Date.now();
    const signature = await signRequest({
      method: "POST",
      path: url.pathname,
      timestamp: signatureTimestamp,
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
          "x-lendloop-timestamp": String(signatureTimestamp),
          "x-lendloop-event-id": event.eventId,
        },
        body,
      });

      if (!response.ok) {
        throw new Error(`Webhook responded with ${response.status}`);
      }

      // The event is out. Close the lease for good.
      await ctx.runMutation(internal.deliveryClaims.completeDelivery, {
        eventId: event.eventId,
        leaseToken,
        state: "delivered",
      });

      return { delivered: true, status: response.status };
    } catch (error) {
      console.error(
        "automation delivery failed",
        event.eventId,
        `attempt ${attempt}/${MAX_DELIVERY_ATTEMPTS}`,
        error,
      );

      // Release the lease **before** scheduling the retry, so a crash
      // between the two leaves the event free rather than stuck behind a
      // lease nobody owns.
      await ctx.runMutation(internal.deliveryClaims.completeDelivery, {
        eventId: event.eventId,
        leaseToken,
        state: "released",
      });

      // Retry with exponential backoff before giving up.
      if (attempt < MAX_DELIVERY_ATTEMPTS) {
        await ctx.runAction(internal.deliveryRetry.scheduleDeliveryRetry, {
          event,
          attempt: attempt + 1,
          delayMs: DELIVERY_BACKOFF_MS * Math.pow(2, attempt - 1),
        });
        return { delivered: false, reason: "retrying", attempt };
      }

      // The final failure is recorded so it is visible and recoverable. The
      // attempt count is part of the detail, so the row says how many times
      // the event was tried — a final failure is distinguishable from a
      // single failed attempt.
      await ctx.runMutation(internal.automation.recordAutomationActivity, {
        type: `${event.type}.delivery_failed`,
        status: "failed",
        idempotencyKey: `delivery:${event.eventId}`,
        loanId: event.loanId,
        requestId: event.requestId,
        eventId: event.eventId,
        detail: `Webhook delivery failed after ${attempt} attempt(s)`,
      });

      // The claim is released, so a later delivery (for example after the
      // webhook is fixed) can still succeed.
      return { delivered: false, reason: "error", attempt };
    }
  },
});
