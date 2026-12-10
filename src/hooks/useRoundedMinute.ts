"use client";

import { useEffect, useState } from "react";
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
 * The value updates once a minute, which is what wakes the subscription up
 * when a date boundary is crossed.
 */
export function useRoundedMinute(): number {
  const [minute, setMinute] = useState(() => roundedMinute());

  useEffect(() => {
    // Re-align to the next minute boundary, then tick every minute.
    let timer: ReturnType<typeof setTimeout>;

    const schedule = () => {
      const now = Date.now();
      const current = roundedMinute(now);
      const next = current + 60_000;
      timer = setTimeout(() => {
        setMinute(roundedMinute());
        schedule();
      }, next - now);
    };

    schedule();
    return () => clearTimeout(timer);
  }, []);

  return minute;
}
