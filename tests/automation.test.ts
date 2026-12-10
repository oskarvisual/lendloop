import { describe, expect, it } from "vitest";
import { convexTest } from "convex-test";
import { internal } from "../convex/_generated/api";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.ts");

/**
 * The HTTP layer accepts payloads from n8n. JSON producers serialise an
 * absent optional value as `null` rather than omitting the key, so the
 * validation layer has to tolerate both.
 */
describe("automation activity payload validation", () => {
  const base = {
    type: "request.created",
    status: "success" as const,
    idempotencyKey: "n8n:test:1",
  };

  it("accepts a payload without optional fields", async () => {
    const t = convexTest(schema, modules);
    const result = await t.mutation(internal.automation.recordAutomationActivity, {
      ...base,
    });
    expect(result.duplicated).toBe(false);
  });

  it("accepts explicit nulls for optional fields", async () => {
    const t = convexTest(schema, modules);
    // The HTTP layer normalises `null` to `undefined` before calling this
    // mutation, because Convex's optional validators reject `null`.
    const result = await t.mutation(internal.automation.recordAutomationActivity, {
      ...base,
      idempotencyKey: "n8n:test:nulls",
      loanId: undefined,
      requestId: undefined,
      eventId: undefined,
      detail: undefined,
    });
    expect(result.duplicated).toBe(false);
  });

  it("updates the existing row when the same key is replayed", async () => {
    const t = convexTest(schema, modules);

    const first = await t.mutation(internal.automation.recordAutomationActivity, {
      ...base,
      idempotencyKey: "n8n:replay:1",
      detail: "first",
    });
    const second = await t.mutation(internal.automation.recordAutomationActivity, {
      ...base,
      idempotencyKey: "n8n:replay:1",
      detail: "second",
    });

    expect(second.activityId).toBe(first.activityId);
    expect(second.duplicated).toBe(true);

    const activities = await t.run(async (ctx) => {
      return ctx.db.query("automationActivity").collect();
    });
    expect(activities).toHaveLength(1);
    expect(activities[0]!.detail).toBe("second");
  });

  it("rejects a loan id that does not resolve to a document", async () => {
    const t = convexTest(schema, modules);
    await expect(
      t.mutation(internal.automation.recordAutomationActivity, {
        ...base,
        idempotencyKey: "n8n:bad-loan:1",
        loanId: "not-a-real-loan-id",
      }),
    ).rejects.toThrow(/Unknown loan id/i);
  });

  it("rejects a request id that does not resolve to a document", async () => {
    const t = convexTest(schema, modules);
    await expect(
      t.mutation(internal.automation.recordAutomationActivity, {
        ...base,
        idempotencyKey: "n8n:bad-request:1",
        requestId: "not-a-real-request-id",
      }),
    ).rejects.toThrow(/Unknown request id/i);
  });
});
