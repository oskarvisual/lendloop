import { DAY_MS } from "./rules";

/**
 * Date handling for loan windows.
 *
 * ## The problem
 *
 * A user picks "from 10 May" and "until 12 May". Those are *calendar days*,
 * not instants. If we store them as UTC midnight and then ask "is this loan
 * overdue?", a loan that is due on 12 May becomes overdue at 00:00 on 12 May —
 * before the borrower has even finished the day they were allowed.
 *
 * ## The rule
 *
 * A loan window is stored as two instants:
 *
 *  - `startDate` — the **start** of the first day (00:00 in `LOAN_TIMEZONE`).
 *  - `dueDate`   — the **end** of the last day (23:59:59.999 in
 *    `LOAN_TIMEZONE`).
 *
 * The last day is therefore inclusive: a loan due on 12 May is overdue only
 * from 00:00 on 13 May.
 *
 * ## The timezone
 *
 * `LOAN_TIMEZONE` is an IANA timezone name (for example `Europe/Madrid`). It
 * is configured on the Convex deployment and must match the timezone the UI
 * renders dates in, otherwise "due 12 May" and "overdue" can disagree.
 *
 * The helpers below compute the offsets with the built-in `Intl` API, so they
 * respect daylight-saving transitions rather than assuming a fixed offset.
 */

/** Default timezone when the deployment does not declare one. */
export const DEFAULT_LOAN_TIMEZONE = "UTC";

/**
 * Offset (in ms) between UTC and the given timezone at the given instant.
 *
 * Positive means the local clock is ahead of UTC.
 */
function timezoneOffsetMs(instant: number, timeZone: string): number {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

  const parts = formatter.formatToParts(new Date(instant));
  const get = (type: string) =>
    Number(parts.find((part) => part.type === type)?.value ?? "0");

  const asUtc = Date.UTC(
    get("year"),
    get("month") - 1,
    get("day"),
    // `hour` can be 24 at midnight in some locales; normalise it to 0.
    get("hour") % 24,
    get("minute"),
    get("second"),
  );

  // `asUtc` is truncated to whole seconds while `instant` may carry
  // milliseconds, so the raw difference would leak the sub-second remainder
  // into every day boundary. Drop it: a timezone offset only ever changes in
  // whole minutes.
  return asUtc - Math.floor(instant / 1000) * 1000;
}

/**
 * Start of the calendar day containing `instant`, in `timeZone`.
 *
 * The offset is not the same at every moment of the day (and changes across
 * DST transitions), so a single shift is not enough: shifting by the offset
 * at `instant` can land on the previous local day when the offset differs
 * between the instant and local midnight. We therefore iterate until the
 * result is stable.
 */
export function startOfDay(instant: number, timeZone: string): number {
  let guess = instant;
  for (let i = 0; i < 3; i++) {
    const offset = timezoneOffsetMs(guess, timeZone);
    const local = guess + offset;
    const startOfLocalDay = Math.floor(local / DAY_MS) * DAY_MS;
    const candidate = startOfLocalDay - offset;
    if (candidate === guess) break;
    guess = candidate;
  }
  return guess;
}

/** End of the calendar day containing `instant`, in `timeZone`. */
export function endOfDay(instant: number, timeZone: string): number {
  return startOfDay(instant, timeZone) + DAY_MS - 1;
}

/**
 * The `YYYY-MM-DD` day key of an instant in `timeZone`.
 *
 * Used for the deterministic reminder idempotency key, so the key follows
 * the borrower's calendar day rather than UTC's.
 */
export function dayKeyInZone(instant: number, timeZone: string): string {
  const offset = timezoneOffsetMs(instant, timeZone);
  const local = new Date(instant + offset);
  return local.toISOString().slice(0, 10);
}

/**
 * Parse a `YYYY-MM-DD` calendar day into the start of that day in
 * `timeZone`.
 *
 * Returns `null` for malformed input or for a date that does not exist in the
 * calendar (for example 2026-02-31).
 */
export function parseDayStart(input: string, timeZone: string): number | null {
  const trimmed = input.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return null;

  const year = Number(trimmed.slice(0, 4));
  const month = Number(trimmed.slice(5, 7));
  const day = Number(trimmed.slice(8, 10));

  // Reject impossible calendar dates before doing any timezone maths.
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return null;
  }

  // Guess the instant, then correct for the offset at that instant. One
  // correction round is enough except within a few hours of a DST change,
  // where we iterate until the result is stable.
  let guess = Date.UTC(year, month - 1, day);
  for (let i = 0; i < 3; i++) {
    const offset = timezoneOffsetMs(guess, timeZone);
    const candidate = Date.UTC(year, month - 1, day) - offset;
    if (candidate === guess) break;
    guess = candidate;
  }

  // Verify the resulting instant really falls on the requested local day.
  if (dayKeyInZone(guess, timeZone) !== trimmed) return null;

  return guess;
}

/**
 * Whether a loan is past its due date.
 *
 * `dueDate` is the end of the last valid day, so a loan is overdue strictly
 * *after* that instant. A loan due today is not overdue until tomorrow.
 */
export function isOverdue(dueDate: number, now: number): boolean {
  return now > dueDate;
}
