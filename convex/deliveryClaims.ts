import { v } from "convex/values";
import { internalMutation, internalQuery } from "./_generated/server";

/**
 * The state of a delivery lease.
 *
 *  - `pending`   — an attempt is in flight and owns the lease.
 *  - `delivered` — the event went out. **Terminal**: the event is never
 *    delivered again.
 *  - `released`  — the attempt failed and released the lease, so a retry can
 *    take it.
 *  - `failed`    — the attempts were exhausted and the failure was recorded.
 *    **Terminal**: the sweeper stops re-driving it.
 */
export type DeliveryState =
  | "pending"
  | "delivered"
  | "released"
  | "failed";

/**
 * How long a `pending` lease is held before another attempt may take it.
 *
 * A process that dies mid-delivery leaves the lease behind. Without an
 * expiry the event would be stuck forever; with it, a later attempt recovers
 * it.
 */
export const DELIVERY_LEASE_MS = 60_000;

/**
 * Claim an event for delivery.
 *
 * The claim is a **lease**, not a bare existence marker:
 *
 *  - `delivered` and `failed` are terminal. The event is never sent again,
 *    whatever the attempt number.
 *  - `pending` is owned by one attempt. Another attempt may take it only
 *    once the lease has expired, which is how a crashed attempt is
 *    recovered.
 *  - `released` is free for the next attempt.
 *
 * The lease carries a `leaseToken`. The attempt that owns the lease must
 * present it to release or complete it, so a late-running attempt cannot
 * release or complete a lease that a newer attempt now owns.
 *
 * The event payload is stored on the claim. That is what makes the claim
 * recoverable: the sweeper can find an orphaned lease and re-drive it,
 * because the event it has to send is right there.
 *
 * This module deliberately has **no** reference to the generated `internal`
 * namespace. It is the bottom of the dependency chain: the modules that
 * schedule a delivery attempt refer to it, and it refers to none of them.
 * That is what keeps the generated types acyclic.
 */
export const claimDelivery = internalMutation({
  args: {
    eventId: v.string(),
    attempt: v.optional(v.number()),
    leaseToken: v.string(),
    event: v.optional(v.any()),
    now: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now();
    const attempt = args.attempt ?? 1;

    const existing = await ctx.db
      .query("deliveryClaims")
      .withIndex("by_eventId", (q) => q.eq("eventId", args.eventId))
      .unique();

    if (existing !== null) {
      // `delivered` and `failed` are terminal. The event must never go out
      // again.
      if (
        existing.state === "delivered" ||
        existing.state === "failed"
      ) {
        return { claimed: false, state: existing.state as DeliveryState };
      }

      const leaseExpiresAt = existing.claimedAt
        ? existing.claimedAt + DELIVERY_LEASE_MS
        : 0;

      const leaseIsStale =
        existing.state === "pending" && now > leaseExpiresAt;

      if (existing.state === "released" || leaseIsStale) {
        await ctx.db.patch(existing._id, {
          state: "pending",
          attempt,
          leaseToken: args.leaseToken,
          claimedAt: now,
          expiresAt: now + DELIVERY_LEASE_MS,
          leaseExpiresAt: now + DELIVERY_LEASE_MS,
          // Keep the stored event if this claim did not carry one, so a
          // recovery attempt never loses the payload.
          ...(args.event !== undefined ? { event: args.event } : {}),
          updatedAt: now,
        });
        return {
          claimed: true,
          state: "pending" as DeliveryState,
          recoveredStaleLease: leaseIsStale,
        };
      }

      // Another attempt holds a live lease.
      return { claimed: false, state: existing.state as DeliveryState };
    }

    await ctx.db.insert("deliveryClaims", {
      eventId: args.eventId,
      state: "pending",
      attempt,
      leaseToken: args.leaseToken,
      claimedAt: now,
      expiresAt: now + DELIVERY_LEASE_MS,
      leaseExpiresAt: now + DELIVERY_LEASE_MS,
      event: args.event,
      createdAt: now,
      updatedAt: now,
    });

    return { claimed: true, state: "pending" as DeliveryState };
  },
});

/**
 * Record the outcome of a delivery attempt.
 *
 * The caller must present the lease token it was given. A mismatch means the
 * lease was taken over by a newer attempt, and the stale attempt must not
 * change its state.
 */
export const completeDelivery = internalMutation({
  args: {
    eventId: v.string(),
    leaseToken: v.string(),
    state: v.union(
      v.literal("delivered"),
      v.literal("released"),
      v.literal("failed"),
    ),
    now: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now();

    const existing = await ctx.db
      .query("deliveryClaims")
      .withIndex("by_eventId", (q) => q.eq("eventId", args.eventId))
      .unique();

    if (existing === null) {
      return { updated: false, reason: "no_claim" };
    }

    // A stale attempt cannot complete or release a lease it no longer owns.
    if (existing.leaseToken !== args.leaseToken) {
      return { updated: false, reason: "lease_not_owned" };
    }

    // `delivered` and `failed` are terminal and are never overwritten.
    if (existing.state === "delivered" || existing.state === "failed") {
      return { updated: false, reason: "already_delivered" };
    }

    await ctx.db.patch(existing._id, {
      state: args.state,
      completedAt: now,
      // A released lease is immediately available to the next attempt.
      expiresAt: args.state === "released" ? now : existing.expiresAt,
      ...(args.state === "failed" ? { gaveUpAt: now } : {}),
      updatedAt: now,
    });

    return { updated: true, state: args.state };
  },
});

/**
 * Mark a claim as undeliverable and terminal.
 *
 * A claim written before the event payload was stored on it cannot be
 * re-driven: the sweeper knows the event id but not what to send. Rather
 * than leaving it to be reported on every sweep, it is moved to the terminal
 * `failed` state.
 *
 * This deliberately bypasses the lease-token check. The sweeper is not the
 * owner of the lease and does not have its token, but it is also not
 * completing a delivery — it is giving up on one that cannot happen.
 */
export const abandonUndeliverableClaim = internalMutation({
  args: { eventId: v.string() },
  handler: async (ctx, args) => {
    const now = Date.now();

    const existing = await ctx.db
      .query("deliveryClaims")
      .withIndex("by_eventId", (q) => q.eq("eventId", args.eventId))
      .unique();

    if (existing === null) {
      return { updated: false, reason: "no_claim" };
    }

    // Terminal states are never overwritten.
    if (existing.state === "delivered" || existing.state === "failed") {
      return { updated: false, reason: "already_delivered" };
    }

    await ctx.db.patch(existing._id, {
      state: "failed",
      completedAt: now,
      gaveUpAt: now,
      expiresAt: now,
      updatedAt: now,
    });

    return { updated: true, state: "failed" };
  },
});

/**
 * Look up the current state of an event's delivery.
 *
 * Used to report the outcome of a delivery and to find events whose lease
 * expired without completing.
 */
export const getDeliveryState = internalMutation({
  args: { eventId: v.string() },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("deliveryClaims")
      .withIndex("by_eventId", (q) => q.eq("eventId", args.eventId))
      .unique();

    if (existing === null) {
      return null;
    }

    return {
      state: existing.state ?? "pending",
      attempt: existing.attempt ?? 1,
      expiresAt: existing.expiresAt ?? 0,
    };
  },
});

/**
 * Find events whose delivery needs a new attempt.
 *
 * Two cases, both of which mean "an event is not being driven any more":
 *
 *  - `released` — the attempt failed and released the lease. Normally the
 *    retry was scheduled in the same transaction that released it, but a
 *    process that died before that transaction committed leaves the lease
 *    behind, and so does a retry that was scheduled but then lost.
 *  - `pending` with an expired lease — the attempt died while holding the
 *    lease. The lease is recoverable, but only if something comes looking
 *    for it.
 *
 * `delivered` and `failed` are terminal and are never returned.
 */
export const findRecoverableDeliveries = internalQuery({
  args: {
    now: v.optional(v.number()),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now();
    const limit = args.limit ?? 50;

    const recoverable: Array<{
      eventId: string;
      state: DeliveryState;
      attempt: number;
      event: unknown;
    }> = [];

    // A released lease is free for the next attempt.
    const released = await ctx.db
      .query("deliveryClaims")
      .withIndex("by_state", (q) => q.eq("state", "released"))
      .take(limit);

    for (const row of released) {
      recoverable.push({
        eventId: row.eventId,
        state: "released",
        attempt: (row.attempt ?? 0) + 1,
        event: row.event,
      });
    }

    // A pending lease whose owner died is recoverable once it expires.
    //
    // The query seeks **straight to the expired leases** with the
    // `(state, leaseExpiresAt)` index, rather than reading the first N
    // pending claims and filtering them in memory. The old form could hide
    // an expired claim behind a batch of live ones: if the first 50 pending
    // claims were all still running, an expired claim further down would
    // never be examined, and it could be deferred over and over under load.
    const expired = await ctx.db
      .query("deliveryClaims")
      .withIndex("by_state_and_leaseExpiry", (q) =>
        q
          .eq("state", "pending")
          .lt("leaseExpiresAt", now),
      )
      .take(limit);

    for (const row of expired) {
      recoverable.push({
        eventId: row.eventId,
        state: "pending",
        attempt: (row.attempt ?? 0) + 1,
        event: row.event,
      });
    }

    return recoverable.slice(0, limit);
  },
});
