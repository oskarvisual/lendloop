import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { requireUser, requireUserForRead, requireUserForList, requireAdminForRead, isAdmin } from "./lib/auth";
import {
  RuleError,
  normalizeCategory,
  normalizeCondition,
  normalizeText,
  assertRule,
} from "./lib/rules";

const TOOL_NAME_MAX = 80;
const TOOL_DESCRIPTION_MAX = 500;

/**
 * PUBLIC listing of available tools.
 *
 * Data minimisation: this intentionally returns **only** the tool name and
 * category. No owner id, no description, no email, no dates. The tool id is
 * included because the UI needs it to link to the detail page; it is an
 * opaque Convex id and carries no personal information.
 */
export const listPublicTools = query({
  args: {
    category: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    let tools;

    if (args.category) {
      const category = normalizeCategory(args.category);
      if (category === null) {
        return [];
      }
      tools = await ctx.db
        .query("tools")
        .withIndex("by_category", (q) => q.eq("category", category))
        .collect();
    } else {
      tools = await ctx.db.query("tools").collect();
    }

    return tools
      .filter((tool) => (tool.status ?? "available") === "available")
      .map((tool) => ({
        id: tool._id,
        name: tool.name,
        category: tool.category,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  },
});

/**
 * Authenticated catalog listing with full details for participants only.
 */
export const listTools = query({
  args: {
    category: v.optional(v.string()),
    onlyAvailable: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const user = await requireUserForList(ctx);
    if (user === null) {
      return [];
    }

    let tools;
    if (args.category) {
      const category = normalizeCategory(args.category);
      if (category === null) {
        return [];
      }
      tools = await ctx.db
        .query("tools")
        .withIndex("by_category", (q) => q.eq("category", category))
        .collect();
    } else {
      tools = await ctx.db.query("tools").collect();
    }

    return tools
      .filter((tool) => {
        const status = tool.status ?? "available";
        if (args.onlyAvailable && status !== "available") return false;
        // Owners and admins see every tool; everyone else sees available ones.
        if (tool.ownerId === user._id || isAdmin(user)) return true;
        return status === "available";
      })
      .map((tool) => ({
        id: tool._id,
        ownerId: tool.ownerId,
        name: tool.name,
        category: tool.category,
        condition: tool.condition ?? null,
        description: tool.description ?? null,
        status: tool.status ?? "available",
        createdAt: tool.createdAt,
        updatedAt: tool.updatedAt,
        isOwner: tool.ownerId === user._id,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  },
});

/** Single tool detail. Only the owner and admins see private fields. */
export const getTool = query({
  args: { toolId: v.id("tools") },
  handler: async (ctx, args) => {
    const user = await requireUserForRead(ctx);
    if (user === null) {
      return null;
    }
    const tool = await ctx.db.get(args.toolId);
    if (tool === null) {
      return null;
    }

    const isOwner = tool.ownerId === user._id;
    const admin = isAdmin(user);
    const status = tool.status ?? "available";

    if (!isOwner && !admin && status !== "available") {
      // A tool that is lent or unavailable is only visible to its owner and
      // to admins. Returning `null` avoids leaking its existence.
      return null;
    }

    return {
      id: tool._id,
      ownerId: tool.ownerId,
      name: tool.name,
      category: tool.category,
      condition: isOwner || admin ? (tool.condition ?? null) : null,
      description: isOwner || admin ? (tool.description ?? null) : null,
      status,
      createdAt: tool.createdAt,
      updatedAt: tool.updatedAt,
      isOwner,
    };
  },
});

/** The signed-in user's own listings. */
export const listMyTools = query({
  args: {},
  handler: async (ctx) => {
    const user = await requireUserForList(ctx);
    if (user === null) {
      return [];
    }
    const tools = await ctx.db
      .query("tools")
      .withIndex("by_owner", (q) => q.eq("ownerId", user._id))
      .collect();

    return tools
      .map((tool) => ({
        id: tool._id,
        name: tool.name,
        category: tool.category,
        condition: tool.condition ?? null,
        description: tool.description ?? null,
        status: tool.status ?? "available",
        createdAt: tool.createdAt,
      }))
      .sort((a, b) => b.createdAt - a.createdAt);
  },
});

/** Publish a new tool listing. */
export const createTool = mutation({
  args: {
    name: v.string(),
    category: v.string(),
    condition: v.optional(v.string()),
    description: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);

    const name = normalizeText(args.name, TOOL_NAME_MAX);
    assertRule(name.length >= 3, "invalid_name", "Name must be at least 3 characters.");

    const category = normalizeCategory(args.category);
    assertRule(category !== null, "invalid_category", "Unknown category.");

    let condition: string | undefined = undefined;
    if (args.condition) {
      const normalized = normalizeCondition(args.condition);
      assertRule(normalized !== null, "invalid_condition", "Unknown condition.");
      condition = normalized ?? undefined;
    }

    const description = args.description
      ? normalizeText(args.description, TOOL_DESCRIPTION_MAX)
      : undefined;

    const now = Date.now();
    const toolId = await ctx.db.insert("tools", {
      ownerId: user._id,
      name,
      category: category as string,
      condition,
      description,
      status: "available",
      createdAt: now,
      updatedAt: now,
    });

    return { toolId };
  },
});

/**
 * Update a listing. Only the owner may edit their own tools.
 */
export const updateTool = mutation({
  args: {
    toolId: v.id("tools"),
    name: v.optional(v.string()),
    category: v.optional(v.string()),
    condition: v.optional(v.string()),
    description: v.optional(v.string()),
    status: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    const tool = await ctx.db.get(args.toolId);
    if (tool === null) {
      throw new RuleError("not_found", "Tool not found.");
    }
    assertRule(
      tool.ownerId === user._id,
      "forbidden",
      "You can only edit your own tools.",
    );

    const patch: Partial<typeof tool> = { updatedAt: Date.now() };

    if (args.name !== undefined) {
      const name = normalizeText(args.name, TOOL_NAME_MAX);
      assertRule(
        name.length >= 3,
        "invalid_name",
        "Name must be at least 3 characters.",
      );
      patch.name = name;
    }
    if (args.category !== undefined) {
      const category = normalizeCategory(args.category);
      assertRule(category !== null, "invalid_category", "Unknown category.");
      patch.category = category as string;
    }
    if (args.condition !== undefined) {
      const normalized = normalizeCondition(args.condition);
      assertRule(normalized !== null, "invalid_condition", "Unknown condition.");
      patch.condition = normalized ?? undefined;
    }
    if (args.description !== undefined) {
      patch.description = normalizeText(args.description, TOOL_DESCRIPTION_MAX);
    }
    if (args.status !== undefined) {
      const allowed = ["available", "reserved", "lent", "unavailable"];
      assertRule(
        allowed.includes(args.status),
        "invalid_status",
        "Unknown status.",
      );
      patch.status = args.status;
    }

    await ctx.db.patch(args.toolId, patch);
    return { ok: true };
  },
});

/**
 * Delete a listing. Owners may delete their own; admins may delete any.
 */
export const deleteTool = mutation({
  args: { toolId: v.id("tools") },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    const tool = await ctx.db.get(args.toolId);
    if (tool === null) {
      throw new RuleError("not_found", "Tool not found.");
    }

    const admin = isAdmin(user);
    assertRule(
      admin || tool.ownerId === user._id,
      "forbidden",
      "You can only delete your own tools.",
    );

    // Block deletion while the tool is tied to a live loan.
    const activeLoans = await ctx.db
      .query("loans")
      .withIndex("by_tool", (q) => q.eq("toolId", args.toolId))
      .filter((q) => q.eq(q.field("status"), "active"))
      .first();
    assertRule(
      activeLoans === null,
      "tool_on_loan",
      "This tool has an active loan and cannot be deleted yet.",
    );

    await ctx.db.delete(args.toolId);
    return { ok: true };
  },
});

/**
 * Admin-only: every listing in the system, for moderation.
 */
export const listAllTools = query({
  args: {},
  handler: async (ctx) => {
    await requireAdminForRead(ctx);
    const tools = await ctx.db.query("tools").collect();
    const owners = new Map<string, string>();
    for (const tool of tools) {
      if (!owners.has(tool.ownerId)) {
        const owner = await ctx.db.get(tool.ownerId);
        owners.set(tool.ownerId, owner?.name ?? "Unknown");
      }
    }
    return tools
      .map((tool) => ({
        id: tool._id,
        ownerId: tool.ownerId,
        ownerName: owners.get(tool.ownerId) ?? "Unknown",
        name: tool.name,
        category: tool.category,
        status: tool.status ?? "available",
        createdAt: tool.createdAt,
      }))
      .sort((a, b) => b.createdAt - a.createdAt);
  },
});
