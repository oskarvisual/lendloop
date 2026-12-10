"use client";

/**
 * Date formatting for the UI.
 *
 * The server stores loan windows as calendar days in `LOAN_TIMEZONE`. If the
 * browser formats them in its own local timezone, a loan due on 12 May could
 * render as "11 May" for a user west of UTC — and would disagree with the
 * server's overdue rule.
 *
 * So the UI uses the same configured timezone. `NEXT_PUBLIC_LOAN_TIMEZONE`
 * must match the Convex deployment's `LOAN_TIMEZONE`.
 */

const configured = process.env.NEXT_PUBLIC_LOAN_TIMEZONE;

/**
 * The timezone the UI renders dates in.
 *
 * Falls back to the browser's locale when the variable is not set, which is
 * the right default for a fresh setup.
 */
export function displayTimezone(): string | undefined {
  return configured && configured.length > 0 ? configured : undefined;
}

/** Format an instant as a date, e.g. "12 May 2026". */
export function formatDate(timestamp: number): string {
  return new Date(timestamp).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: displayTimezone(),
  });
}

/** Format an instant as a date and time, e.g. "12 May 2026, 14:05". */
export function formatDateTime(timestamp: number): string {
  return new Date(timestamp).toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: displayTimezone(),
  });
}

/**
 * The `YYYY-MM-DD` value of an instant in the display timezone, for use as
 * the value of an `<input type="date">`.
 */
export function dateInputValue(timestamp: number): string {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZone: displayTimezone(),
  });
  return formatter.format(new Date(timestamp));
}

/**
 * Relative time, e.g. "2 days ago".
 */
export function relativeTime(timestamp: number, now: number = Date.now()): string {
  const diff = now - timestamp;
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;

  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;

  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} day${days === 1 ? "" : "s"} ago`;

  const months = Math.floor(days / 30);
  return `${months} month${months === 1 ? "" : "s"} ago`;
}
