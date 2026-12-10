import { v } from "convex/values";
import { internalAction, internalMutation } from "./_generated/server";
import { internal } from "./_generated/api";

/**
 * The result of one sweep.
 *
 * The explicit annotation breaks the inference cycle: the sweeper reaches the
 * generated `internal` namespace, so without it TypeScript would have to
 * infer the result types of the functions it calls.
 */
export type SweepOutcome = {
  found: number;
  scheduled: number;
};

/**
 * How long to wait before the next sweep.
 *
 * It has to be longer than the lease lifetime, so that a claim whose owner
 * died is only picked up once the lease has actually expired.
 */
export const SWEEP_INTERVAL_MS = 60_000;

/**
 * Re-drive deliveries that are no longer being driven by anything.
 *
 * ## Why this exists
 *
 * The lease in `deliveryClaims` makes a crashed attempt *recoverable* — but
 * recoverable only if something comes looking for it. Two gaps made that
 * "something" optional:
 *
 *  1. The lease was released in one call and the retry scheduled in another.
 *     A process that died between the two left the event free with nothing
 *     scheduled. (This is now fixed inside a single mutation, but the
 *     sweeper is the backstop.)
 *  2. An attempt that died while holding the lease left a `pending` claim
 *     that expired. The lease became claimable, but again, nothing was
 *     necessarily going to claim it.
 *
 * The sweeper closes both: it finds the claims that are not `delivered` and
 * not `failed`, and schedules a fresh attempt for each.
 *
 * ## How it is driven
 *
 * Two ways, because neither is sufficient on its own:
 *
 *  - **A cron job** (`convex/crons.ts`). This is the normal way to run a
 *    periodic job on Convex Cloud.
 *  - **Self-scheduling.** The sweeper schedules its next run at the end of
 *    every run.
 *
 * The self-scheduling half matters because the **self-hosted Convex backend
 * stores cron definitions but does not run them** — the cron runner is part
 * of the hosted deployment's infrastructure. On a self-hosted deployment the
 * cron never fires, so without the self-scheduling fallback an orphaned
 * event would sit there forever.
 *
 * The self-scheduled run is safe to have alongside the cron: both only ever
 * *schedule* an attempt, and the attempt takes the lease, so two runs
 * cannot both deliver the same event. The second one finds the lease held
 * and stops.
 *
 * ## Why it is safe to run repeatedly
 *
 * - `delivered` and `failed` are terminal and are never picked up.
 * - The attempt number advances, so the backoff keeps growing rather than
 *   spinning.
 */
export const sweepDeliveries = internalAction({
  args: {
    now: v.optional(v.number()),
    limit: v.optional(v.number()),
    /**
     * Whether this run should schedule the next one.
     *
     * `true` (the default) keeps the self-scheduling chain alive. The cron
     * passes `false`, because the cron is already a periodic driver: if the
     * cron also rescheduled itself, every cron run would start a *second*
     * perpetual chain, and the number of chains would grow without bound.
     *
     * So: the cron drives the sweep on its own schedule, and the
     * self-scheduled chain is a fallback for deployments whose cron does not
     * run. Exactly one of them is active at a time.
     */
    reschedule: v.optional(v.boolean()),
  },
  handler: async (ctx, args): Promise<SweepOutcome> => {
    const now = args.now ?? Date.now();
    const limit = args.limit ?? 50;
    const shouldReschedule = args.reschedule !== false;

    if (shouldReschedule) {
      // Ask the **mutation** to schedule the next sweep.
      //
      // Scheduling from an action is not atomic with the action: if the
      // action dies before it reaches the scheduling call — or before it
      // reaches this call at all — the chain ends. With no working cron to
      // restart it, the pending events would wait forever.
      //
      // Scheduling from a mutation *is* atomic with the mutation, so the
      // successor is guaranteed to exist once the mutation commits.
      //
      // The mutation is the **only** thing that schedules a successor. When
      // the sweep scheduled one itself *and* asked the mutation to, every
      // sweep would create two chains and the number of chains would grow
      // without bound.
      await ctx.runMutation(
        internal.deliverySweeper.ensureSweeperRunning,
        {},
      );
    }

    const recoverable = await ctx.runQuery(
      internal.deliveryClaims.findRecoverableDeliveries,
      { now, limit },
    );

    let scheduled = 0;
    for (const item of recoverable) {
      // A claim with no payload cannot be re-driven: the sweeper knows the
      // event id but not what to send. This happens only for a claim written
      // before the payload was stored on it.
      //
      // Such a claim is marked `failed` rather than left alone, so the
      // sweeper stops reporting it on every run. The event is unrecoverable
      // in any case: the payload is gone.
      if (item.event === null || item.event === undefined) {
        console.warn(
          "automation sweep: claim has no payload, marking it failed",
          item.eventId,
        );
        await ctx.runMutation(
          internal.deliveryClaims.abandonUndeliverableClaim,
          { eventId: item.eventId },
        );
        continue;
      }

      // Scheduling a delivery attempt is a side effect, so it is scheduled
      // through the mutation that owns the scheduling — which also checks
      // that the claim is not terminal. The sweeper should not wait for a
      // webhook round trip per event.
      const result = await ctx.runMutation(
        internal.deliverySchedule.scheduleAttempt,
        {
          eventId: item.eventId,
          attempt: item.attempt,
          event: item.event,
        },
      );

      if (result?.scheduled === true) {
        scheduled++;
      }
    }

    if (scheduled > 0) {
      console.log("automation sweep: re-drove", scheduled, "delivery(s)");
    }

    return { found: recoverable.length, scheduled };
  },
});

/**
 * Make sure the sweeper is running.
 *
 * The sweeper schedules its own next run, so the chain only has to be
 * started once. It is started from `emitEvent`, so the chain comes back up
 * after a deployment restart.
 *
 * The cron job in `convex/crons.ts` does **not** start a chain: the cron
 * runs the sweep on its own schedule and passes `reschedule: false`, so the
 * two drivers never both keep a chain alive. Exactly one of them is active
 * at a time.
 *
 * The "is it already running?" check keeps the chain from being duplicated:
 * if a sweep is already scheduled within the next interval, nothing is
 * scheduled again.
 */
export const ensureSweeperRunning = internalMutation({
  args: {},
  handler: async (ctx) => {
    // Look for a sweep that is already scheduled.
    //
    // The scheduled functions live in a system table, so this is a read of
    // the scheduler's own queue rather than a query over our tables.
    const scheduled = await ctx.db.system.query("_scheduled_functions").collect();

    const now = Date.now();
    // The scheduled function's name is the module path plus the export. The
    // extension is not guaranteed — the deployment records
    // `deliverySweeper.js:sweepDeliveries` while the in-memory test runtime
    // records `deliverySweeper:sweepDeliveries` — so the check matches on
    // the parts that are always there.
    const isSweep = (row: { name?: string; scheduledTime?: number }) =>
      typeof row.name === "string" &&
      row.name.includes("deliverySweeper") &&
      row.name.includes("sweepDeliveries");

    // Only a **pending** sweep counts as a running chain.
    //
    // A sweep that has already run, failed or been cancelled is not a chain
    // anybody is relying on, even if its scheduled time is in the future: a
    // cancelled run keeps its slot in the scheduler's history, and treating
    // it as "already running" would mean the sweeper never starts again.
    const isPending = (row: { state?: { kind?: string } }) =>
      row.state?.kind === "pending";

    // **Any** pending sweep counts as a running chain.
    //
    // The window used to be limited to the next interval, which meant a sweep
    // scheduled further out did not count and every call started another
    // chain. The number of chains then grew without bound: each sweep
    // created two successors, and the sweeper ran several times per interval
    // for the lifetime of the deployment.
    //
    // There is no reason to prefer a sweep further out over a nearer one:
    // either way the sweeper runs within the next interval, and the claim
    // it recovers is the same one.
    const pendingSweeps = scheduled
      .filter(isSweep)
      .filter(isPending)
      .map((row) => row.scheduledTime ?? 0)
      .filter((time) => time > now)
      .sort((a, b) => a - b);

    const nextSweep = pendingSweeps[0];

    if (nextSweep !== undefined) {
      // A sweep is already scheduled. Do not start a second chain.
      return { started: false, nextSweep, pending: pendingSweeps.length };
    }

    await ctx.scheduler.runAfter(
      SWEEP_INTERVAL_MS,
      internal.deliverySweeper.sweepDeliveries,
      // `reschedule: true`: this starts the self-sustaining chain. The cron
      // does not start a chain, because it is already a periodic driver.
      { reschedule: true },
    );

    return { started: true, pending: 0 };
  },
});
