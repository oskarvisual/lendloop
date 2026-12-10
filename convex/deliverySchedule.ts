import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import { internal } from "./_generated/api";

/**
 * Release a delivery lease **and** schedule the next attempt, atomically.
 *
 * ## The gap this closes
 *
 * The lease used to be released in one call and the retry scheduled in
 * another. A process that died between the two left the event free with
 * nothing scheduled to pick it up — the lease was recoverable, but nothing
 * was going to recover it.
 *
 * Scheduling from a mutation is atomic with the mutation itself: if this
 * mutation commits, the retry is guaranteed to be queued; if it fails,
 * nothing is released and nothing is scheduled. The event cannot be stranded
 * between the two.
 *
 * ## Why this is its own module
 *
 * It schedules `deliveryAttempt.runAttempt`, and it is the only module that
 * refers to the generated `internal` namespace for a *scheduled* function.
 * `deliveryAttempt` refers only to `deliveryClaims`, which refers to no
 * other module. That keeps the generated types acyclic — a module that both
 * scheduled a function and was scheduled by it would make the inferred
 * return types circular.
 */
export const releaseAndScheduleRetry = internalMutation({
  args: {
    eventId: v.string(),
    leaseToken: v.string(),
    attempt: v.number(),
    delayMs: v.number(),
    event: v.optional(v.any()),
  },
  handler: async (ctx, args) => {
    const now = Date.now();

    const existing = await ctx.db
      .query("deliveryClaims")
      .withIndex("by_eventId", (q) => q.eq("eventId", args.eventId))
      .unique();

    if (existing === null) {
      return { updated: false, reason: "no_claim" };
    }

    // A stale attempt must not release a lease a newer attempt owns.
    if (existing.leaseToken !== args.leaseToken) {
      return { updated: false, reason: "lease_not_owned" };
    }

    // Terminal states are never overwritten.
    if (existing.state === "delivered" || existing.state === "failed") {
      return { updated: false, reason: "already_delivered" };
    }

    await ctx.db.patch(existing._id, {
      state: "released",
      completedAt: now,
      expiresAt: now,
      // Keep the payload so the retry (or the sweeper) can send it.
      ...(args.event !== undefined ? { event: args.event } : {}),
    });

    // Scheduling is part of the same transaction as the release, so the
    // event cannot end up free with nothing scheduled to pick it up.
    await ctx.scheduler.runAfter(
      args.delayMs,
      internal.deliveryAttempt.runAttempt,
      {
        event: args.event ?? existing.event,
        attempt: args.attempt,
      },
    );

    return { updated: true, state: "released", scheduled: true };
  },
});

/**
 * Schedule an attempt for an event the sweeper recovered.
 *
 * The sweeper runs on a schedule, so it cannot rely on "release now, schedule
 * now" being atomic — there is nothing to release. It schedules the attempt
 * directly.
 */
export const scheduleAttempt = internalMutation({
  args: {
    eventId: v.string(),
    attempt: v.number(),
    event: v.any(),
    delayMs: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("deliveryClaims")
      .withIndex("by_eventId", (q) => q.eq("eventId", args.eventId))
      .unique();

    // Terminal states are never re-driven.
    if (
      existing !== null &&
      (existing.state === "delivered" || existing.state === "failed")
    ) {
      return { scheduled: false, reason: "already_delivered" };
    }

    await ctx.scheduler.runAfter(
      args.delayMs ?? 0,
      internal.deliveryAttempt.runAttempt,
      { event: args.event, attempt: args.attempt },
    );

    return { scheduled: true };
  },
});
