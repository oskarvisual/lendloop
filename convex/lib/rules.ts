import { v } from "convex/values";
import {
  TOOL_CATEGORIES,
  TOOL_CONDITIONS,
  type ToolCategory,
  type ToolCondition,
} from "../schema";
import { dayKeyInZone, endOfDay, parseDayStart, startOfDay } from "./dates";

/* -------------------------------------------------------------------------- */
/* Validation helpers                                                         */
/* -------------------------------------------------------------------------- */

/** Trim + collapse internal whitespace, then enforce a length window. */
export function normalizeText(input: string, maxLength: number): string {
  return input.replace(/\s+/g, " ").trim().slice(0, maxLength);
}

/**
 * Normalise a user supplied category into the canonical vocabulary.
 * Returns `null` when the value cannot be mapped, so callers can reject it.
 */
export function normalizeCategory(input: string): ToolCategory | null {
  const slug = input
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, "-")
    .replace(/[^a-z-]/g, "")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");

  return (TOOL_CATEGORIES as readonly string[]).includes(slug)
    ? (slug as ToolCategory)
    : null;
}

export function normalizeCondition(input: string): ToolCondition | null {
  const slug = input.trim().toLowerCase().replace(/[\s_]+/g, "-");
  return (TOOL_CONDITIONS as readonly string[]).includes(slug)
    ? (slug as ToolCondition)
    : null;
}

/**
 * Parse a date input into an epoch-ms timestamp.
 *
 * Accepts epoch milliseconds (number) or an ISO `YYYY-MM-DD` string. Returns
 * `null` for anything malformed so the mutation layer can reject it.
 *
 * For the string form this is the **start of the day** in UTC. Loan windows
 * use the timezone-aware helpers in `lib/dates.ts` instead; this function
 * remains for timestamps that are genuinely instants.
 */
export function parseDate(input: number | string): number | null {
  if (typeof input === "number") {
    if (!Number.isFinite(input)) return null;
    return Math.trunc(input);
  }
  const trimmed = input.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return null;
  const parsed = Date.parse(`${trimmed}T00:00:00.000Z`);
  if (Number.isNaN(parsed)) return null;
  // Reject impossible calendar dates such as 2024-02-31 which Date.parse
  // would otherwise roll over into March.
  const asDate = new Date(parsed);
  if (asDate.toISOString().slice(0, 10) !== trimmed) return null;
  return parsed;
}

export const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * A loan window is valid when it starts before it ends and does not exceed
 * `maxDays`. Returns a discriminated result so callers can surface a precise
 * error message.
 */
export type DateRangeResult =
  | { ok: true; startDate: number; endDate: number }
  | { ok: false; reason: "invalid" | "reversed" | "too_long" | "in_past" };

/**
 * Validate a borrow window expressed in calendar days.
 *
 * `startDate` is the start of the first day and `endDate` is the **end of the
 * last day**, both in `timeZone`. Storing the end of the last day is what
 * makes the return day inclusive: a loan due on 12 May is not overdue until
 * 13 May.
 */
export function validateDateRange(
  startRaw: number | string,
  endRaw: number | string,
  opts: { maxDays?: number; now?: number; timeZone?: string } = {},
): DateRangeResult {
  const { maxDays = 60, now = Date.now(), timeZone = "UTC" } = opts;

  // Numeric inputs are instants and are used as-is.
  const startInstant =
    typeof startRaw === "number" ? startRaw : parseDayStart(startRaw, timeZone);
  const endInstant =
    typeof endRaw === "number" ? endRaw : parseDayStart(endRaw, timeZone);

  if (startInstant === null || endInstant === null) {
    return { ok: false, reason: "invalid" };
  }

  const startDate = startOfDay(startInstant, timeZone);
  const endDate = endOfDay(endInstant, timeZone);

  if (endInstant < startInstant) {
    return { ok: false, reason: "reversed" };
  }
  if (endInstant - startInstant > maxDays * DAY_MS) {
    return { ok: false, reason: "too_long" };
  }
  // A request may start today but not in the past. Compare on day boundaries
  // so a request for "today" is still valid late at night.
  if (startDate < startOfDay(now, timeZone)) {
    return { ok: false, reason: "in_past" };
  }
  return { ok: true, startDate, endDate };
}

/* -------------------------------------------------------------------------- */
/* Convex validators                                                           */
/* -------------------------------------------------------------------------- */

export const toolNameValidator = v.string();
export const toolCategoryValidator = v.string();
export const toolDescriptionValidator = v.optional(v.string());
export const toolConditionValidator = v.optional(v.string());

export const requestStartValidator = v.union(v.number(), v.string());
export const requestEndValidator = v.union(v.number(), v.string());

/* -------------------------------------------------------------------------- */
/* Error helpers                                                               */
/* -------------------------------------------------------------------------- */

/**
 * Convex surfaces thrown errors to the client. We use a stable `code` prefix
 * so the UI can branch on the failure reason without string-matching prose.
 */
export class RuleError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "RuleError";
  }
}

export function assertRule(
  condition: boolean,
  code: string,
  message: string,
): asserts condition {
  if (!condition) {
    throw new RuleError(code, message);
  }
}

/* -------------------------------------------------------------------------- */
/* Date formatting helpers                                                      */
/* -------------------------------------------------------------------------- */

/**
 * Stable `YYYY-MM-DD` key for a timestamp, used to build deterministic
 * idempotency keys such as `loanId:reminder:2026-12-09`.
 *
 * Defaults to the UTC day. Use `dayKeyInZone` when the key must follow the
 * borrower's calendar day.
 */
export function dayKey(timestamp: number): string {
  return new Date(timestamp).toISOString().slice(0, 10);
}

/**
 * Deterministic reminder key for a loan on a given day.
 *
 * The day is the borrower's local day (see `loanTimezone()`), so the daily
 * reminder runs once per calendar day in the user's timezone rather than
 * once per UTC day.
 */
export function reminderIdempotencyKey(
  loanId: string,
  timestamp: number,
  timeZone: string = "UTC",
): string {
  return `${loanId}:reminder:${dayKeyInZone(timestamp, timeZone)}`;
}
