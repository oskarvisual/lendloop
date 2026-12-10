import { describe, expect, it } from "vitest";
import {
  normalizeCategory,
  normalizeCondition,
  normalizeText,
  parseDate,
  validateDateRange,
  dayKey,
  reminderIdempotencyKey,
  DAY_MS,
} from "../convex/lib/rules";

describe("normalizeText", () => {
  it("trims and collapses internal whitespace", () => {
    expect(normalizeText("  cordless   drill  ", 80)).toBe("cordless drill");
  });

  it("truncates to the maximum length", () => {
    expect(normalizeText("a".repeat(200), 10)).toHaveLength(10);
  });

  it("keeps non-ascii characters intact", () => {
    expect(normalizeText("  Martillo  de  impacto ", 80)).toBe(
      "Martillo de impacto",
    );
  });
});

describe("normalizeCategory", () => {
  it("maps a canonical category to itself", () => {
    expect(normalizeCategory("power-tools")).toBe("power-tools");
  });

  it("normalises spacing, case and underscores", () => {
    expect(normalizeCategory("Power Tools")).toBe("power-tools");
    expect(normalizeCategory("POWER_TOOLS")).toBe("power-tools");
    expect(normalizeCategory("  power   tools ")).toBe("power-tools");
  });

  it("rejects unknown categories", () => {
    expect(normalizeCategory("spaceship")).toBeNull();
    expect(normalizeCategory("")).toBeNull();
    expect(normalizeCategory("power-tools!")).toBe("power-tools");
  });
});

describe("normalizeCondition", () => {
  it("normalises known conditions", () => {
    expect(normalizeCondition("Excellent")).toBe("excellent");
    expect(normalizeCondition("new")).toBe("new");
  });

  it("rejects unknown conditions", () => {
    expect(normalizeCondition("destroyed")).toBeNull();
  });
});

describe("parseDate", () => {
  it("parses an ISO date into UTC midnight", () => {
    expect(parseDate("2026-12-09")).toBe(
      Date.parse("2026-12-09T00:00:00.000Z"),
    );
  });

  it("passes epoch milliseconds through", () => {
    expect(parseDate(1_700_000_000_000)).toBe(1_700_000_000_000);
  });

  it("rejects malformed input", () => {
    expect(parseDate("not-a-date")).toBeNull();
    expect(parseDate("2026-13-01")).toBeNull();
    expect(parseDate("")).toBeNull();
    expect(parseDate(Number.NaN)).toBeNull();
  });

  it("rejects calendar dates that do not exist", () => {
    // Date.parse would roll 2026-02-31 over into March.
    expect(parseDate("2026-02-31")).toBeNull();
  });
});

describe("validateDateRange", () => {
  const now = Date.parse("2026-12-09T12:00:00.000Z");

  it("accepts a valid range", () => {
    const result = validateDateRange("2026-12-10", "2026-12-12", { now });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.startDate).toBe(Date.parse("2026-12-10T00:00:00.000Z"));
      // The end of the last day, so the return day is inclusive.
      expect(result.endDate).toBe(Date.parse("2026-12-12T23:59:59.999Z"));
    }
  });

  it("accepts a single-day range", () => {
    expect(validateDateRange("2026-12-10", "2026-12-10", { now }).ok).toBe(true);
  });

  it("accepts a range starting today", () => {
    expect(validateDateRange("2026-12-09", "2026-12-11", { now }).ok).toBe(true);
  });

  it("rejects a reversed range", () => {
    const result = validateDateRange("2026-12-12", "2026-12-10", { now });
    expect(result).toEqual({ ok: false, reason: "reversed" });
  });

  it("rejects a range that starts in the past", () => {
    const result = validateDateRange("2026-12-01", "2026-12-12", { now });
    expect(result).toEqual({ ok: false, reason: "in_past" });
  });

  it("rejects a range longer than the maximum", () => {
    const result = validateDateRange("2026-12-10", "2027-06-12", {
      now,
      maxDays: 30,
    });
    expect(result).toEqual({ ok: false, reason: "too_long" });
  });

  it("rejects malformed dates", () => {
    expect(validateDateRange("nope", "2026-12-12", { now })).toEqual({
      ok: false,
      reason: "invalid",
    });
  });

  it("honours the maximum length boundary exactly", () => {
    const start = "2026-12-10";
    const end = new Date(
      Date.parse("2026-12-10T00:00:00.000Z") + 30 * DAY_MS,
    )
      .toISOString()
      .slice(0, 10);
    expect(validateDateRange(start, end, { now, maxDays: 30 }).ok).toBe(true);
  });
});

describe("dayKey and reminderIdempotencyKey", () => {
  it("formats a timestamp as a UTC day bucket", () => {
    expect(dayKey(Date.parse("2026-12-09T23:59:59.000Z"))).toBe("2026-12-09");
  });

  it("builds a deterministic per-loan, per-day key", () => {
    const loanId = "abc123";
    const timestamp = Date.parse("2026-12-09T08:00:00.000Z");
    expect(reminderIdempotencyKey(loanId, timestamp)).toBe(
      "abc123:reminder:2026-12-09",
    );
  });

  it("produces the same key for different times on the same day", () => {
    const morning = Date.parse("2026-12-09T01:00:00.000Z");
    const evening = Date.parse("2026-12-09T23:00:00.000Z");
    expect(reminderIdempotencyKey("loan", morning)).toBe(
      reminderIdempotencyKey("loan", evening),
    );
  });

  it("produces a different key on a different day", () => {
    const day1 = Date.parse("2026-12-09T12:00:00.000Z");
    const day2 = Date.parse("2026-12-10T12:00:00.000Z");
    expect(reminderIdempotencyKey("loan", day1)).not.toBe(
      reminderIdempotencyKey("loan", day2),
    );
  });
});
