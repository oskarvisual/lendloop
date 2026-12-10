/**
 * The "current time" a query should reason about.
 *
 * ## Why this is an argument and not `Date.now()`
 *
 * The tool's availability is **derived** from its loans: a loan that starts
 * tomorrow makes the tool `reserved`, and the same loan makes it `lent`
 * tomorrow. That derivation needs the current time.
 *
 * A Convex query is a subscription: it re-runs when the data it reads
 * changes. It does **not** re-run when the wall clock moves — the Convex
 * documentation is explicit that "the query is not re-run when `Date.now()`
 * changes" — so a query that derives its result from `Date.now()` returns a
 * stale value in an open subscription. A badge would keep saying
 * `reserved` after the loan had started.
 *
 * Passing the time in as an argument fixes that: the client supplies the
 * time, and when it changes, the subscription's arguments change, so Convex
 * re-runs the query.
 *
 * ## Why it is rounded to the minute
 *
 * The Convex documentation recommends rounding the argument down so that
 * requests within the same minute share it — otherwise the query cache is
 * invalidated on every call, and every subscriber re-runs on every tick.
 * A minute is also the granularity that matters: a loan boundary is a whole
 * day, so a minute of staleness is invisible.
 *
 * ## The fallback
 *
 * A caller that does not supply the time gets the server's clock. That is
 * correct for a one-shot query — a request, a CLI call — but it cannot be
 * relied on for a live subscription, because nothing would make it re-run.
 */
export const MINUTE_MS = 60_000;

/**
 * Round a timestamp down to the start of its minute.
 *
 * The client uses this so that every request within the same minute uses
 * the same argument, and the query cache stays warm.
 */
export function roundedMinute(now: number = Date.now()): number {
  return Math.floor(now / MINUTE_MS) * MINUTE_MS;
}

/**
 * The time a query should reason about.
 *
 * Uses the caller-supplied time when there is one, and the server's clock
 * otherwise.
 */
export function queryNow(now?: number): number {
  return now ?? Date.now();
}
