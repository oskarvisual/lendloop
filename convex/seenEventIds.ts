import { v } from "convex/values";
import { internalMutation } from "./_generated/server";

/**
 * Record an event id so that a replay of the same delivery is rejected.
 *
 * The timestamp inside a signature limits how long a captured request stays
 * valid, but a request could still be replayed inside that window. Recording
 * the event id on first use turns the second delivery into a hard rejection.
 *
 * Returns `true` when the event id had already been seen.
 */
export const consumeEventId = internalMutation({
  args: {
    eventId: v.string(),
    expiresAt: v.number(),
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("seenEventIds")
      .withIndex("by_eventId", (q) => q.eq("eventId", args.eventId))
      .unique();

    if (existing !== null) {
      return { seen: true };
    }

    await ctx.db.insert("seenEventIds", {
      eventId: args.eventId,
      expiresAt: args.expiresAt,
      createdAt: Date.now(),
    });

    return { seen: false };
  },
});

/**
 * Remove event ids whose freshness window has passed.
 *
 * Called opportunistically on each authenticated request, so the table stays
 * bounded instead of growing for the lifetime of the deployment.
 */
export const pruneSeenEventIds = internalMutation({
  args: { now: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now();
    const stale = await ctx.db
      .query("seenEventIds")
      .withIndex("by_expiresAt", (q) => q.lt("expiresAt", now))
      .collect();
    for (const row of stale) {
      await ctx.db.delete(row._id);
    }
    return { pruned: stale.length };
  },
});
