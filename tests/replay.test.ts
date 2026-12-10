import { describe, expect, it } from "vitest";
import { convexTest } from "convex-test";
import { internal } from "../convex/_generated/api";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.ts");

/**
 * The event-id bookkeeping is what turns a captured request into a hard
 * rejection rather than a re-delivery.
 */
describe("event id consumption", () => {
  it("claims an event id the first time", async () => {
    const t = convexTest(schema, modules);

    const first = await t.mutation(internal.seenEventIds.consumeEventId, {
      eventId: "request.created:1",
      expiresAt: Date.now() + 60_000,
    });
    expect(first.seen).toBe(false);

    const second = await t.mutation(internal.seenEventIds.consumeEventId, {
      eventId: "request.created:1",
      expiresAt: Date.now() + 60_000,
    });
    expect(second.seen).toBe(true);
  });

  it("treats different event ids as different", async () => {
    const t = convexTest(schema, modules);

    await t.mutation(internal.seenEventIds.consumeEventId, {
      eventId: "request.created:1",
      expiresAt: Date.now() + 60_000,
    });
    const other = await t.mutation(internal.seenEventIds.consumeEventId, {
      eventId: "request.created:2",
      expiresAt: Date.now() + 60_000,
    });
    expect(other.seen).toBe(false);
  });

  it("prunes ids whose freshness window has passed", async () => {
    const t = convexTest(schema, modules);
    const now = Date.now();

    await t.mutation(internal.seenEventIds.consumeEventId, {
      eventId: "stale",
      expiresAt: now - 1_000,
    });
    await t.mutation(internal.seenEventIds.consumeEventId, {
      eventId: "fresh",
      expiresAt: now + 60_000,
    });

    const pruned = await t.mutation(internal.seenEventIds.pruneSeenEventIds, {
      now,
    });
    expect(pruned.pruned).toBe(1);

    // The pruned id can be claimed again; the fresh one cannot.
    const reclaimed = await t.mutation(internal.seenEventIds.consumeEventId, {
      eventId: "stale",
      expiresAt: now + 60_000,
    });
    expect(reclaimed.seen).toBe(false);

    const stillSeen = await t.mutation(internal.seenEventIds.consumeEventId, {
      eventId: "fresh",
      expiresAt: now + 60_000,
    });
    expect(stillSeen.seen).toBe(true);
  });
});

/**
 * The delivery claim stops a retry from sending the same notification twice.
 */
describe("delivery claims", () => {
  it("claims an event once", async () => {
    const t = convexTest(schema, modules);

    const first = await t.mutation(internal.automation.claimDelivery, {
      eventId: "request.created:1",
    });
    expect(first.claimed).toBe(true);

    const second = await t.mutation(internal.automation.claimDelivery, {
      eventId: "request.created:1",
    });
    expect(second.claimed).toBe(false);
  });

  it("claims different events independently", async () => {
    const t = convexTest(schema, modules);

    await t.mutation(internal.automation.claimDelivery, {
      eventId: "request.created:1",
    });
    const other = await t.mutation(internal.automation.claimDelivery, {
      eventId: "request.created:2",
    });
    expect(other.claimed).toBe(true);
  });
});
