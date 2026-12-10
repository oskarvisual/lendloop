import { v } from "convex/values";
import { internalMutation } from "./_generated/server";

/**
 * The state of a delivery lease.
 *
 *  - `pending`  — an attempt is in flight and owns the lease.
 *  - `delivered` — the event went out. **Terminal**: the event is never
 *    delivered again.
 *  - `released` — the attempt failed and released the lease, so a retry can
 *    take it.
 */
export type DeliveryState = "pending" | "delivered" | "released";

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
 *  - `delivered` is terminal. The event is never sent again, whatever the
 *    attempt number.
 *  - `pending` is owned by one attempt. Another attempt may take it only
 *    once the lease has expired, which is how a crashed attempt is
 *    recovered.
 *  - `released` is free for the next attempt.
 *
 * The lease carries a `leaseToken`. The attempt that owns the lease must
 * present it to release or complete it, so a late-running attempt cannot
 * release or complete a lease that a newer attempt now owns.
 */
export const claimDelivery = internalMutation({
  args: {
    eventId: v.string(),
    attempt: v.optional(v.number()),
    leaseToken: v.string(),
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
      // Delivered is terminal. The event must never go out again.
      if (existing.state === "delivered") {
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
      createdAt: now,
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
    state: v.union(v.literal("delivered"), v.literal("released")),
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

    // `delivered` is terminal and is never overwritten.
    if (existing.state === "delivered") {
      return { updated: false, reason: "already_delivered" };
    }

    await ctx.db.patch(existing._id, {
      state: args.state,
      completedAt: now,
      // A released lease is immediately available to the next attempt.
      expiresAt: args.state === "released" ? now : existing.expiresAt,
    });

    return { updated: true, state: args.state };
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
