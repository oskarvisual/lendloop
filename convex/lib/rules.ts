import { v } from "convex/values";
import {
  TOOL_CATEGORIES,
  TOOL_CONDITIONS,
  type ToolCategory,
  type ToolCondition,
} from "../schema";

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

export function validateDateRange(
  startRaw: number | string,
  endRaw: number | string,
  opts: { maxDays?: number; now?: number } = {},
): DateRangeResult {
  const { maxDays = 60, now = Date.now() } = opts;

  const startDate = parseDate(startRaw);
  const endDate = parseDate(endRaw);
  if (startDate === null || endDate === null) {
    return { ok: false, reason: "invalid" };
  }
  if (endDate < startDate) {
    return { ok: false, reason: "reversed" };
  }
  if (endDate - startDate > maxDays * DAY_MS) {
    return { ok: false, reason: "too_long" };
  }
  // A request may start today but not in the past. Compare on day boundaries
  // so a request for "today" is still valid late at night.
  const today = Math.floor(now / DAY_MS) * DAY_MS;
  if (startDate < today) {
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
/* Date formatting helpers (UTC day buckets)                                   */
/* -------------------------------------------------------------------------- */

/**
 * Stable `YYYY-MM-DD` key for a timestamp, used to build deterministic
 * idempotency keys such as `loanId:reminder:2026-12-09`.
 */
export function dayKey(timestamp: number): string {
  return new Date(timestamp).toISOString().slice(0, 10);
}

export function reminderIdempotencyKey(loanId: string, timestamp: number): string {
  return `${loanId}:reminder:${dayKey(timestamp)}`;
}
