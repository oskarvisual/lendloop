import { describe, expect, it } from "vitest";
import { convexTest } from "convex-test";
import { internal } from "../convex/_generated/api";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.ts");

/**
 * Bootstrapping the first administrator.
 *
 * There is deliberately no public self-promotion path — the admin panel is
 * only visible to administrators, so a new user cannot promote themselves.
 * The internal mutation is what somebody with the deployment's admin key
 * calls, once.
 */
describe("bootstrapping an administrator", () => {
  const CLERK_ID = "user_2abcDEF";

  it("creates the user and grants the role when there is no row yet", async () => {
    const t = convexTest(schema, modules);

    const result = await t.mutation(internal.users.bootstrapAdmin, {
      clerkId: CLERK_ID,
      name: "Alice",
      email: "alice@example.com",
    });

    expect(result.ok).toBe(true);
    expect(result.created).toBe(true);

    const users = await t.run(async (ctx) => {
      return ctx.db.query("users").collect();
    });
    expect(users).toHaveLength(1);
    expect(users[0].clerkId).toBe(CLERK_ID);
    expect(users[0].role).toBe("admin");
  });

  it("grants the role to an existing user without creating a second one", async () => {
    const t = convexTest(schema, modules);

    await t.run(async (ctx) => {
      await ctx.db.insert("users", {
        clerkId: CLERK_ID,
        name: "Alice",
        createdAt: 1,
        updatedAt: 1,
      });
    });

    const result = await t.mutation(internal.users.bootstrapAdmin, {
      clerkId: CLERK_ID,
    });

    expect(result.ok).toBe(true);
    expect(result.created).toBe(false);

    const users = await t.run(async (ctx) => {
      return ctx.db.query("users").collect();
    });
    expect(users).toHaveLength(1);
    expect(users[0].role).toBe("admin");
  });

  it("is idempotent", async () => {
    const t = convexTest(schema, modules);

    await t.mutation(internal.users.bootstrapAdmin, { clerkId: CLERK_ID });
    await t.mutation(internal.users.bootstrapAdmin, { clerkId: CLERK_ID });
    await t.mutation(internal.users.bootstrapAdmin, { clerkId: CLERK_ID });

    const users = await t.run(async (ctx) => {
      return ctx.db.query("users").collect();
    });
    expect(users).toHaveLength(1);
    expect(users[0].role).toBe("admin");
  });

  it("does not touch the other users", async () => {
    const t = convexTest(schema, modules);

    await t.run(async (ctx) => {
      await ctx.db.insert("users", {
        clerkId: "user_someoneElse",
        createdAt: 1,
        updatedAt: 1,
      });
    });

    await t.mutation(internal.users.bootstrapAdmin, { clerkId: CLERK_ID });

    const users = await t.run(async (ctx) => {
      return ctx.db.query("users").collect();
    });
    expect(users).toHaveLength(2);

    const other = users.find((u) => u.clerkId === "user_someoneElse");
    expect(other?.role ?? "user").toBe("user");
  });

  it("is not reachable from the client", async () => {
    // The internal namespace is not part of the public API, so a client
    // cannot call it. This is what stops a public self-promotion path.
    const api = await import("../convex/_generated/api");
    expect("bootstrapAdmin" in api.api.users).toBe(false);
  });
});
