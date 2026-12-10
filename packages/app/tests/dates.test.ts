import { describe, expect, it } from "vitest";
import {
  startOfDay,
  endOfDay,
  dayKeyInZone,
  parseDayStart,
  isOverdue,
} from "../convex/lib/dates";
import { validateDateRange, reminderIdempotencyKey } from "../convex/lib/rules";

const UTC = "UTC";
const MADRID = "Europe/Madrid";

describe("startOfDay / endOfDay", () => {
  it("returns the UTC day bounds", () => {
    const instant = Date.parse("2026-12-09T15:30:00.000Z");
    expect(startOfDay(instant, UTC)).toBe(
      Date.parse("2026-12-09T00:00:00.000Z"),
    );
    expect(endOfDay(instant, UTC)).toBe(
      Date.parse("2026-12-09T23:59:59.999Z"),
    );
  });

  it("lands exactly on midnight, not a fraction past it", () => {
    // Regression: the timezone offset was computed from a whole-second value
    // while the instant carried milliseconds, so the day boundary inherited
    // the sub-second remainder.
    const instant = Date.parse("2026-12-10T04:01:22.894Z");
    expect(startOfDay(instant, UTC) % 1000).toBe(0);
    expect(startOfDay(instant, UTC)).toBe(
      Date.parse("2026-12-10T00:00:00.000Z"),
    );
    expect(endOfDay(instant, UTC)).toBe(
      Date.parse("2026-12-10T23:59:59.999Z"),
    );
  });

  it("stays on the right day when the instant has milliseconds", () => {
    for (const ms of [0, 1, 500, 999]) {
      const instant = Date.parse("2026-12-10T12:00:00.000Z") + ms;
      expect(dayKeyInZone(startOfDay(instant, UTC), UTC)).toBe("2026-12-10");
      expect(dayKeyInZone(startOfDay(instant, MADRID), MADRID)).toBe(
        "2026-12-10",
      );
    }
  });

  it("respects a timezone ahead of UTC", () => {
    // 2026-12-09T15:30Z is 16:30 in Madrid (UTC+1 in December).
    const instant = Date.parse("2026-12-09T15:30:00.000Z");
    expect(startOfDay(instant, MADRID)).toBe(
      Date.parse("2026-12-08T23:00:00.000Z"),
    );
    expect(endOfDay(instant, MADRID)).toBe(
      Date.parse("2026-12-09T22:59:59.999Z"),
    );
  });

  it("handles the summer offset in Madrid", () => {
    // 2026-07-09T15:30Z is 17:30 in Madrid (UTC+2 in July).
    const instant = Date.parse("2026-07-09T15:30:00.000Z");
    expect(startOfDay(instant, MADRID)).toBe(
      Date.parse("2026-07-08T22:00:00.000Z"),
    );
  });

  it("makes endOfDay exactly one day after startOfDay", () => {
    const instant = Date.parse("2026-03-29T01:00:00.000Z");
    for (const zone of [UTC, MADRID]) {
      expect(endOfDay(instant, zone) - startOfDay(instant, zone)).toBe(
        24 * 60 * 60 * 1000 - 1,
      );
    }
  });
});

describe("dayKeyInZone", () => {
  it("uses the local calendar day", () => {
    // 2026-12-09T23:30Z is already 00:30 on the 10th in Madrid.
    const instant = Date.parse("2026-12-09T23:30:00.000Z");
    expect(dayKeyInZone(instant, UTC)).toBe("2026-12-09");
    expect(dayKeyInZone(instant, MADRID)).toBe("2026-12-10");
  });
});

describe("parseDayStart", () => {
  it("parses a calendar day in the given timezone", () => {
    expect(parseDayStart("2026-12-09", UTC)).toBe(
      Date.parse("2026-12-09T00:00:00.000Z"),
    );
    expect(parseDayStart("2026-12-09", MADRID)).toBe(
      Date.parse("2026-12-08T23:00:00.000Z"),
    );
  });

  it("rejects malformed input", () => {
    expect(parseDayStart("nope", UTC)).toBeNull();
    expect(parseDayStart("", UTC)).toBeNull();
    expect(parseDayStart("2026-13-01", UTC)).toBeNull();
  });

  it("rejects a date that does not exist", () => {
    expect(parseDayStart("2026-02-31", UTC)).toBeNull();
  });

  it("round-trips through dayKeyInZone", () => {
    for (const zone of [UTC, MADRID]) {
      const instant = parseDayStart("2026-07-04", zone)!;
      expect(dayKeyInZone(instant, zone)).toBe("2026-07-04");
    }
  });
});

describe("validateDateRange", () => {
  const noon = Date.parse("2026-12-09T12:00:00.000Z");

  it("stores the end of the last day so the return day is inclusive", () => {
    const result = validateDateRange("2026-12-10", "2026-12-12", {
      now: noon,
      timeZone: UTC,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.startDate).toBe(Date.parse("2026-12-10T00:00:00.000Z"));
    // The end of 12 December, not its start.
    expect(result.endDate).toBe(Date.parse("2026-12-12T23:59:59.999Z"));
  });

  it("applies the timezone to both bounds", () => {
    const result = validateDateRange("2026-12-10", "2026-12-12", {
      now: noon,
      timeZone: MADRID,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.startDate).toBe(Date.parse("2026-12-09T23:00:00.000Z"));
    expect(result.endDate).toBe(Date.parse("2026-12-12T22:59:59.999Z"));
  });

  it("accepts a single-day range", () => {
    const result = validateDateRange("2026-12-10", "2026-12-10", {
      now: noon,
      timeZone: UTC,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.endDate - result.startDate).toBe(24 * 60 * 60 * 1000 - 1);
  });

  it("accepts a range starting today", () => {
    expect(
      validateDateRange("2026-12-09", "2026-12-11", { now: noon, timeZone: UTC })
        .ok,
    ).toBe(true);
  });

  it("rejects a reversed range", () => {
    expect(
      validateDateRange("2026-12-12", "2026-12-10", { now: noon, timeZone: UTC }),
    ).toEqual({ ok: false, reason: "reversed" });
  });

  it("rejects a range that starts in the past", () => {
    expect(
      validateDateRange("2026-12-01", "2026-12-12", { now: noon, timeZone: UTC }),
    ).toEqual({ ok: false, reason: "in_past" });
  });

  it("rejects a range longer than the maximum", () => {
    expect(
      validateDateRange("2026-12-10", "2027-06-12", {
        now: noon,
        timeZone: UTC,
        maxDays: 30,
      }),
    ).toEqual({ ok: false, reason: "too_long" });
  });

  it("rejects malformed dates", () => {
    expect(
      validateDateRange("nope", "2026-12-12", { now: noon, timeZone: UTC }),
    ).toEqual({ ok: false, reason: "invalid" });
  });

  it("treats a start date in the local past as past", () => {
    // 2026-12-09T23:30Z is 00:30 on the 10th in Madrid. A request for the
    // 9th is therefore *past* there, while in UTC the 9th is still today.
    const lateEvening = Date.parse("2026-12-09T23:30:00.000Z");
    expect(
      validateDateRange("2026-12-09", "2026-12-11", {
        now: lateEvening,
        timeZone: MADRID,
      }).ok,
    ).toBe(false);
    expect(
      validateDateRange("2026-12-09", "2026-12-11", {
        now: lateEvening,
        timeZone: UTC,
      }).ok,
    ).toBe(true);
  });
});

describe("isOverdue", () => {
  it("is not overdue during the last valid day", () => {
    const dueDate = Date.parse("2026-12-12T23:59:59.999Z");
    // Anywhere inside the return day, including the very end of it.
    expect(isOverdue(dueDate, Date.parse("2026-12-12T00:00:00.000Z"))).toBe(
      false,
    );
    expect(isOverdue(dueDate, Date.parse("2026-12-12T23:59:59.999Z"))).toBe(
      false,
    );
  });

  it("is overdue once the next day starts", () => {
    const dueDate = Date.parse("2026-12-12T23:59:59.999Z");
    expect(isOverdue(dueDate, Date.parse("2026-12-13T00:00:00.000Z"))).toBe(
      true,
    );
  });
});

describe("reminderIdempotencyKey", () => {
  it("uses the local calendar day", () => {
    const instant = Date.parse("2026-12-09T23:30:00.000Z");
    expect(reminderIdempotencyKey("loan", instant, MADRID)).toBe(
      "loan:reminder:2026-12-10",
    );
    expect(reminderIdempotencyKey("loan", instant, UTC)).toBe(
      "loan:reminder:2026-12-09",
    );
  });

  it("is stable across a day in the same timezone", () => {
    // Both instants fall on 9 December in Madrid: 09:00 and 17:00 local.
    const morning = Date.parse("2026-12-09T08:00:00.000Z");
    const evening = Date.parse("2026-12-09T16:00:00.000Z");
    expect(reminderIdempotencyKey("loan", morning, MADRID)).toBe(
      reminderIdempotencyKey("loan", evening, MADRID),
    );
  });

  it("differs on a different day", () => {
    const day1 = Date.parse("2026-12-09T12:00:00.000Z");
    const day2 = Date.parse("2026-12-10T12:00:00.000Z");
    expect(reminderIdempotencyKey("loan", day1, MADRID)).not.toBe(
      reminderIdempotencyKey("loan", day2, MADRID),
    );
  });
});
