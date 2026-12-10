import { v } from "convex/values";
import { internalMutation, mutation, query } from "./_generated/server";
import { requireAdmin, requireUserForRead, requireAdminForRead, isAdmin } from "./lib/auth";
import { RuleError } from "./lib/rules";

/**
 * The signed-in user's own profile. Safe for the authenticated UI.
 *
 * Returns `null` when the user has not been provisioned yet, which happens
 * when their very first action was a read. The row is created by the first
 * mutation they perform.
 */
export const me = query({
  args: {},
  handler: async (ctx) => {
    const user = await requireUserForRead(ctx);
    if (user === null) {
      return null;
    }
    return {
      id: user._id,
      name: user.name ?? null,
      email: user.email ?? null,
      role: user.role ?? "user",
      trustedLender: user.trustedLender ?? false,
      isAdmin: isAdmin(user),
    };
  },
});

/**
 * Admin-only directory of users, used for moderation and for granting the
 * `trustedLender` flag. Never exposed to regular users.
 */
export const listUsers = query({
  args: {},
  handler: async (ctx) => {
    await requireAdminForRead(ctx);
    const users = await ctx.db.query("users").collect();
    return users.map((u) => ({
      id: u._id,
      name: u.name ?? null,
      email: u.email ?? null,
      role: u.role ?? "user",
      trustedLender: u.trustedLender ?? false,
      createdAt: u.createdAt,
    }));
  },
});

/**
 * Admin-only mutation to grant or revoke the trusted-lender flag and to
 * promote/demote admins.
 */
export const setUserFlags = mutation({
  args: {
    userId: v.id("users"),
    trustedLender: v.optional(v.boolean()),
    role: v.optional(v.union(v.literal("user"), v.literal("admin"))),
  },
  handler: async (ctx, args) => {
    const admin = await requireAdmin(ctx);

    const target = await ctx.db.get(args.userId);
    if (target === null) {
      throw new RuleError("not_found", "User not found.");
    }
    if (target._id === admin._id && args.role === "user") {
      throw new RuleError(
        "cannot_demote_self",
        "You cannot remove your own administrator role.",
      );
    }

    const patch: Partial<typeof target> = { updatedAt: Date.now() };
    if (args.trustedLender !== undefined) {
      patch.trustedLender = args.trustedLender;
    }
    if (args.role !== undefined) {
      patch.role = args.role;
    }

    await ctx.db.patch(args.userId, patch);
    return { ok: true };
  },
});

/**
 * Internal-only role grant.
 *
 * There is deliberately no public path that promotes a user to admin: an
 * admin promotes other users through `setUserFlags`. This internal function
 * exists so the very first admin can be bootstrapped (from a script, the
 * Convex dashboard, or a test) without opening a self-promotion hole.
 */
export const grantRole = internalMutation({
  args: {
    userId: v.id("users"),
    role: v.union(v.literal("user"), v.literal("admin")),
  },
  handler: async (ctx, args) => {
    const target = await ctx.db.get(args.userId);
    if (target === null) {
      throw new RuleError("not_found", "User not found.");
    }
    await ctx.db.patch(args.userId, {
      role: args.role,
      updatedAt: Date.now(),
    });
    return { ok: true };
  },
});

/**
 * Bootstrap the first administrator, by their Clerk user id.
 *
 * A user row is only created the first time somebody performs a mutation, so
 * a brand-new account may not have one yet. This creates the row if it is
 * missing and grants the role, so the very first admin can be bootstrapped
 * before they have done anything else in the app.
 *
 * Like `grantRole`, it is internal: there is no public path to it, so it
 * cannot be used to promote yourself from the UI.
 */
export const bootstrapAdmin = internalMutation({
  args: {
    clerkId: v.string(),
    name: v.optional(v.string()),
    email: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("users")
      .withIndex("by_clerkId", (q) => q.eq("clerkId", args.clerkId))
      .unique();

    const now = Date.now();

    if (existing !== null) {
      await ctx.db.patch(existing._id, {
        role: "admin",
        updatedAt: now,
      });
      return { ok: true, userId: existing._id, created: false };
    }

    const userId = await ctx.db.insert("users", {
      clerkId: args.clerkId,
      name: args.name,
      email: args.email,
      role: "admin",
      createdAt: now,
      updatedAt: now,
    });

    return { ok: true, userId, created: true };
  },
});
