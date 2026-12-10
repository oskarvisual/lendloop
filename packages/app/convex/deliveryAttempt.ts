import { v } from "convex/values";
import { internalAction } from "./_generated/server";
import { env } from "./_generated/server";
import { internal } from "./_generated/api";
import { canonicalize } from "./lib/signing";
import { signRequest } from "./lib/signedRequest";
import type { AutomationEvent } from "./lib/events";

/**
 * How many times a delivery is attempted before it is given up on.
 */
export const MAX_DELIVERY_ATTEMPTS = 3;

/**
 * Base delay between attempts, in milliseconds. Grows exponentially.
 */
export const DELIVERY_BACKOFF_MS = 5_000;

/**
 * The result of one delivery attempt.
 *
 * The explicit annotation matters: without it TypeScript has to infer the
 * return type, and because the action reaches the generated `internal`
 * namespace, inference becomes circular.
 */
export type DeliveryOutcome = {
  delivered: boolean;
  reason?: string;
  state?: string;
  attempt?: number;
  status?: number;
};

/**
 * Make **one** delivery attempt.
 *
 * This is the unit of work the scheduler and the sweeper both drive. It is
 * separate from the orchestrator in `delivery.ts` so that the generated
 * types stay acyclic: this module refers to the lease primitives and to the
 * atomic scheduler, and the scheduler refers back to *this* module — but
 * this module never refers to the scheduler's caller.
 *
 * ## What this guarantees
 *
 * - **At least once.** A failed attempt is retried with exponential backoff.
 *   The lease is released *and* the retry is scheduled in a **single
 *   mutation**, so a crash between the two cannot strand the event.
 * - **Not lost.** A delivery that exhausts its attempts is recorded as a
 *   failed activity and moves to the terminal `failed` state, so it is
 *   visible in the dashboard and can be recovered by hand.
 *
 * ## What this does *not* guarantee
 *
 * - **Not exactly once.** The lease stops two Convex attempts from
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
 */
export const runAttempt = internalAction({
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
        // The event is stored on the claim so that an orphaned lease can be
        // recovered by the sweeper: without the payload, the sweeper would
        // know the event id but not what to send.
        event,
      },
    )) as { claimed: boolean; state?: string };
    if (claim.claimed === false) {
      // Already delivered, already given up, or another attempt holds a live
      // lease.
      return { delivered: false, reason: "not_claimed", state: claim.state };
    }

    // Without a webhook configured there is nothing to deliver. This is
    // recorded so the gap is visible rather than silent.
    //
    // The claim goes to the terminal `failed` state rather than `released`:
    // there is no point re-driving an event that has nowhere to go, and
    // leaving it `released` would make the sweeper pick it up forever.
    // Configuring the URL later still recovers it — the payload is on the
    // claim, so a fresh attempt with the same payload can send it.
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
      await ctx.runMutation(internal.deliveryClaims.completeDelivery, {
        eventId: event.eventId,
        leaseToken,
        state: "failed",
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

      // Retry with exponential backoff before giving up.
      if (attempt < MAX_DELIVERY_ATTEMPTS) {
        // The lease is released **and** the retry is scheduled in a single
        // mutation. Scheduling from a mutation is atomic with it, so the
        // event can never end up free with nothing scheduled to pick it up
        // — which is what happened when these were two separate calls.
        await ctx.runMutation(
          internal.deliverySchedule.releaseAndScheduleRetry,
          {
            eventId: event.eventId,
            leaseToken,
            attempt: attempt + 1,
            delayMs: DELIVERY_BACKOFF_MS * Math.pow(2, attempt - 1),
            event,
          },
        );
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

      // The claim moves to the terminal `failed` state. The sweeper looks for
      // `released` and expired `pending` leases; `failed` is what stops it
      // from re-driving an event that has already given up.
      //
      // The event stays recoverable: the payload is on the claim, so a manual
      // attempt with the same payload can still send it.
      await ctx.runMutation(internal.deliveryClaims.completeDelivery, {
        eventId: event.eventId,
        leaseToken,
        state: "failed",
      });

      return { delivered: false, reason: "error", attempt };
    }
  },
});
