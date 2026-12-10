"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { roundedMinute } from "@convex/lib/clock";

/**
 * The current time, rounded down to the minute.
 *
 * ## Why the client supplies the time
 *
 * A Convex query is a subscription: it re-runs when the data it reads
 * changes. It does **not** re-run when the wall clock moves — the Convex
 * documentation is explicit that "the query is not re-run when `Date.now()`
 * changes" — so a query that derives its result from `Date.now()` returns a
 * stale value in an open subscription.
 *
 * The tool's availability is exactly such a derivation: a booking that
 * starts tomorrow makes the tool `reserved` today and `lent` tomorrow. If
 * the time were read on the server, the badge would keep saying `reserved`
 * after the loan had started, until something else changed a document.
 *
 * Passing the time in as an argument fixes it: when the argument changes,
 * the subscription's arguments change, and Convex re-runs the query.
 *
 * ## Why it is rounded to the minute
 *
 * Rounding means every request within the same minute shares the same
 * argument, so the query cache stays warm instead of being invalidated on
 * every call. A minute of staleness is invisible: a loan boundary is a
 * whole day.
 *
 * ## Why `useSyncExternalStore`
 *
 * `cacheComponents` is enabled, so Next.js prerenders the route. A Client
 * Component is prerendered too, and `Date.now()` during that prerender is
 * an *unstable value*: it would be baked into the static HTML and not
 * recomputed on each visit. Next.js rejects it outright:
 *
 * > Next.js encountered the unstable value `Date.now()` in a Client
 * > Component.
 *
 * The documented fix is to move the read into the client. `useSyncExternalStore`
 * does that without a `setState` in an effect — it has a *server snapshot*,
 * which is the stable `undefined` the prerender needs, and it switches to
 * the real clock once the client has mounted.
 *
 * The caller is expected to skip its query while the value is `undefined`,
 * so the first render does not ask Convex for a time it does not have.
 */
export function useRoundedMinute(): number | undefined {
  const minute = useSyncExternalStore(
    subscribeToMinute,
    getClientMinute,
    getServerMinute,
  );

  return minute;
}

/**
 * The server snapshot: no time at all.
 *
 * The prerender must not depend on the wall clock, so the server reports
 * "I do not know yet". The client takes over on hydration.
 */
function getServerMinute(): number | undefined {
  return undefined;
}

/** The client snapshot: the current minute. */
function getClientMinute(): number {
  return roundedMinute();
}

/**
 * Subscribe to the minute boundary.
 *
 * The callback fires when the minute changes, which is what wakes the
 * Convex subscription up when a date boundary is crossed.
 */
function subscribeToMinute(onChange: () => void): () => void {
  let timer: ReturnType<typeof setTimeout>;

  const schedule = () => {
    const now = Date.now();
    const next = roundedMinute(now) + 60_000;
    timer = setTimeout(() => {
      onChange();
      schedule();
    }, next - now);
  };

  schedule();

  return () => clearTimeout(timer);
}

/**
 * The default dates for a request form.
 *
 * They are read on the client, after hydration, rather than during the
 * render. `cacheComponents` is enabled, so the route is prerendered, and
 * `Date.now()` during a prerender is an unstable value: Next.js rejects it
 * with "Next.js encountered the unstable value `Date.now()` in a Client
 * Component".
 *
 * The form starts empty and fills itself in once the client mounts.
 */
export function useDefaultDateRange(
  durationDays = 3,
): { startDate: string; endDate: string } {
  const [dates, setDates] = useState<{ startDate: string; endDate: string }>({
    startDate: "",
    endDate: "",
  });

  useEffect(() => {
    // The timer callback is where the state changes, not the effect body:
    // React discourages a synchronous `setState` in an effect body because
    // it causes a cascading render.
    const timer = setTimeout(() => {
      const start = Date.now();
      setDates({
        startDate: toDateInput(start),
        endDate: toDateInput(start + durationDays * 24 * 60 * 60 * 1000),
      });
    }, 0);

    return () => clearTimeout(timer);
  }, [durationDays]);

  return dates;
}

/** A timestamp as `YYYY-MM-DD`, in the local timezone. */
function toDateInput(timestamp: number): string {
  const date = new Date(timestamp);
  const year = date.getFullYear();
  const month = `${date.getMonth() + 1}`.padStart(2, "0");
  const day = `${date.getDate()}`.padStart(2, "0");
  return `${year}-${month}-${day}`;
}
