import { describe, expect, it } from "vitest";
import { convexTest } from "convex-test";
import { internal } from "../convex/_generated/api";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.ts");

/**
 * The operation result and the effect it records are written in one
 * transaction. That is what makes a lost HTTP response recoverable: the
 * caller repeats the request and gets the original result back, without the
 * effect running twice.
 */
describe("operation results", () => {
  it("runs the effect once and replays the stored result", async () => {
    const t = convexTest(schema, modules);

    const first = await t.mutation(internal.operationResults.runActivityOperation, {
      type: "request.created",
      status: "success",
      idempotencyKey: "op:1",
      eventId: "event:1",
      expiresAt: Date.now() + 60_000,
    });
    expect(first.replayed).toBe(false);

    const second = await t.mutation(internal.operationResults.runActivityOperation, {
      type: "request.created",
      status: "success",
      idempotencyKey: "op:1",
      eventId: "event:1",
      expiresAt: Date.now() + 60_000,
    });
    expect(second.replayed).toBe(true);
    expect(second.response).toBe(first.response);

    // The effect ran exactly once.
    const activities = await t.run(async (ctx) => {
      return ctx.db.query("automationActivity").collect();
    });
    expect(activities).toHaveLength(1);
  });

  it("replays the result for a different event id with the same key", async () => {
    const t = convexTest(schema, modules);

    const first = await t.mutation(internal.operationResults.runActivityOperation, {
      type: "request.created",
      status: "success",
      idempotencyKey: "op:shared",
      eventId: "event:a",
      expiresAt: Date.now() + 60_000,
    });

    // A retry of the same logical operation, from a different attempt.
    const retry = await t.mutation(internal.operationResults.runActivityOperation, {
      type: "request.created",
      status: "success",
      idempotencyKey: "op:shared",
      eventId: "event:b",
      expiresAt: Date.now() + 60_000,
    });

    expect(retry.replayed).toBe(true);
    expect(retry.response).toBe(first.response);

    const activities = await t.run(async (ctx) => {
      return ctx.db.query("automationActivity").collect();
    });
    expect(activities).toHaveLength(1);
  });

  it("records a notification once", async () => {
    const t = convexTest(schema, modules);

    const first = await t.mutation(
      internal.operationResults.runNotificationOperation,
      {
        type: "request.created",
        recipientId: "users|1",
        eventId: "event:n",
        idempotencyKey: "notify:event:n",
        expiresAt: Date.now() + 60_000,
      },
    );
    expect(first.replayed).toBe(false);

    const second = await t.mutation(
      internal.operationResults.runNotificationOperation,
      {
        type: "request.created",
        recipientId: "users|1",
        eventId: "event:n",
        idempotencyKey: "notify:event:n",
        expiresAt: Date.now() + 60_000,
      },
    );
    expect(second.replayed).toBe(true);
    expect(second.response).toBe(first.response);
  });

  it("prunes results whose window has passed", async () => {
    const t = convexTest(schema, modules);
    const now = 1_000_000;

    await t.mutation(internal.operationResults.runActivityOperation, {
      type: "request.created",
      status: "success",
      idempotencyKey: "op:stale",
      eventId: "event:s",
      expiresAt: now - 1_000,
    });
    await t.mutation(internal.operationResults.runActivityOperation, {
      type: "request.created",
      status: "success",
      idempotencyKey: "op:fresh",
      eventId: "event:f",
      expiresAt: now + 60_000,
    });

    const pruned = await t.mutation(
      internal.operationResults.pruneOperationResults,
      { now },
    );
    expect(pruned.pruned).toBe(1);

    // The pruned operation can run again; the fresh one still replays.
    const reclaimed = await t.mutation(
      internal.operationResults.runActivityOperation,
      {
        type: "request.created",
        status: "success",
        idempotencyKey: "op:stale",
        eventId: "event:s",
        expiresAt: now + 60_000,
      },
    );
    expect(reclaimed.replayed).toBe(false);

    const stillReplayed = await t.mutation(
      internal.operationResults.runActivityOperation,
      {
        type: "request.created",
        status: "success",
        idempotencyKey: "op:fresh",
        eventId: "event:f",
        expiresAt: now + 60_000,
      },
    );
    expect(stillReplayed.replayed).toBe(true);
  });
});
