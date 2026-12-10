import { v } from "convex/values";
import { internalAction } from "./_generated/server";
import { internal } from "./_generated/api";
import type { DeliveryOutcome } from "./deliveryAttempt";

/**
 * Deliver an automation event to the n8n webhook.
 *
 * This is the entry point that the rest of the application schedules. It
 * delegates the actual work to `deliveryAttempt.runAttempt`, which is the
 * unit of work the scheduler and the sweeper both drive.
 *
 * The split exists for two reasons:
 *
 *  - **The generated types stay acyclic.** `deliveryAttempt` refers to the
 *    atomic scheduler, and the scheduler refers back to `deliveryAttempt`.
 *    If the orchestrator were also the thing being scheduled, the inferred
 *    types would be circular.
 *  - **The sweeper can drive an attempt** without going through the
 *    orchestrator's event construction, so a recovered event goes out
 *    exactly as it was first built.
 *
 * The explicit return type matters: without it TypeScript would have to
 * infer the type of `runAction`'s result, and that inference is circular
 * because the action reaches the generated `internal` namespace.
 */
export const deliverEvent = internalAction({
  args: { event: v.any(), attempt: v.optional(v.number()) },
  handler: async (
    ctx,
    args,
  ): Promise<DeliveryOutcome> => {
    const result = await ctx.runAction(
      internal.deliveryAttempt.runAttempt,
      { event: args.event, attempt: args.attempt },
    );
    return result;
  },
});
