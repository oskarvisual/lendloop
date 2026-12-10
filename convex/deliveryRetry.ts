import { v } from "convex/values";
import { internalAction } from "./_generated/server";
import { internal } from "./_generated/api";

/**
 * Schedule the next delivery attempt.
 *
 * This lives in its own module so that `delivery.deliverEvent` can schedule a
 * retry without referring to itself through the generated `internal`
 * namespace — a self-reference makes the generated types circular and the
 * action's own type becomes unresolvable.
 */
export const scheduleDeliveryRetry = internalAction({
  args: {
    event: v.any(),
    attempt: v.number(),
    delayMs: v.number(),
  },
  handler: async (ctx, args) => {
    await ctx.scheduler.runAfter(
      args.delayMs,
      internal.delivery.deliverEvent,
      { event: args.event, attempt: args.attempt },
    );
    return { scheduled: true };
  },
});
