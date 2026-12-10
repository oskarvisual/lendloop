import { describe, expect, it } from "vitest";
import { convexTest } from "convex-test";
import { api } from "../convex/_generated/api";
import schema from "../convex/schema";
import { roundedMinute } from "../convex/lib/clock";

const modules = import.meta.glob("../convex/**/*.ts");

/**
 * The tool's availability is derived from the loans, so it needs the current
 * time. A Convex query is a subscription: it re-runs when the data it reads
 * changes, but **not** when the wall clock moves. The Convex documentation is
 * explicit about that:
 *
 * > The query is not re-run when `Date.now()` changes, because it wouldn't be
 * > desirable to re-run a query every millisecond. So, if your query depends
 * > on the current time, it might return stale results.
 *
 * So the time comes in as an argument. When the argument changes, the
 * subscription's arguments change, and Convex re-runs the query.
 */

const day = 86_400_000;

function setup() {
  const t = convexTest(schema, modules);
  const alice = t.withIdentity({ subject: "clerk_alice", name: "Alice" });
  const bob = t.withIdentity({ subject: "clerk_bob", name: "Bob" });
  return { t, alice, bob };
}

describe("the query time is an argument", () => {
  it("rounds the minute down, so the cache stays warm", () => {
    const base = 1_700_000_000_000;
    // Round to a minute boundary first.
    const minute = roundedMinute(base);
    expect(minute % 60_000).toBe(0);
    expect(roundedMinute(base)).toBe(minute);

    // Every request within the same minute shares the same argument.
    expect(roundedMinute(minute + 1_000)).toBe(minute);
    expect(roundedMinute(minute + 59_999)).toBe(minute);
    // The next minute is a different argument.
    expect(roundedMinute(minute + 60_000)).not.toBe(minute);
  });

  it("derives the status at the time the client supplies", async () => {
    const { alice, bob } = setup();

    const { toolId } = await alice.mutation(api.tools.createTool, {
      name: "Drill",
      category: "power-tools",
    });

    // A loan that starts in the middle of next week.
    const start = Date.now() + 7 * day;
    const { requestId } = await bob.mutation(api.requests.createRequest, {
      toolId,
      startDate: new Date(start).toISOString().slice(0, 10),
      endDate: new Date(start + 3 * day).toISOString().slice(0, 10),
    });
    await alice.mutation(api.requests.approveRequest, { requestId });

    // Before the loan starts, the tool is reserved.
    const before = await alice.query(api.tools.getTool, {
      toolId,
      now: start - day,
    });
    expect(before?.status).toBe("reserved");

    // After it starts, the same query — with a later time — says lent.
    // This is the crossing the subscription would otherwise miss.
    const after = await alice.query(api.tools.getTool, {
      toolId,
      now: start + day,
    });
    expect(after?.status).toBe("lent");
  });

  it("falls back to the server clock when the client supplies no time", async () => {
    const { alice } = setup();

    const { toolId } = await alice.mutation(api.tools.createTool, {
      name: "Drill",
      category: "power-tools",
    });

    // A one-shot query without a time still works.
    const tool = await alice.query(api.tools.getTool, { toolId });
    expect(tool?.status).toBe("available");
  });
});
