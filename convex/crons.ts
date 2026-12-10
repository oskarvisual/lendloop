import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();

/**
 * Sweep for deliveries that are no longer being driven.
 *
 * The lease makes a crashed attempt recoverable, but recoverable only if
 * something comes looking for it. This runs every minute so an orphaned
 * event is picked up within a minute rather than waiting for a human.
 *
 * The interval is short because the lease expires after 60 seconds: a sweep
 * that ran less often than the lease lifetime would leave events waiting
 * longer than they need to.
 */
crons.interval(
  "sweep orphaned deliveries",
  { minutes: 1 },
  internal.deliverySweeper.sweepDeliveries,
  {},
);

export default crons;
