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
import { activeLoansForTool, deriveToolStatus } from "./lib/toolStatus";
import { queryNow } from "./lib/clock";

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
    /**
     * The current time, supplied by the client.
     *
     * The status is derived from the loans, and a loan boundary is a date.
     * A subscription does not re-run when the clock moves, so the time has
     * to come in as an argument for the client to be woken up. See
     * `lib/clock.ts`.
     */
    now: v.optional(v.number()),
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

    // The status is **derived** from the loans, not read from a stored
    // field. A tool can be lent now and reserved for later at the same
    // time, so one field cannot describe it — and a stored field goes stale
    // the moment a loan starts or ends.
    const now = queryNow(args.now);
    const available: Array<{ id: string; name: string; category: string }> =
      [];

    for (const tool of tools) {
      const loans = await activeLoansForTool(ctx, tool._id);
      const status = deriveToolStatus(loans, now, tool.status);
      if (status !== "available") {
        continue;
      }
      available.push({
        id: tool._id,
        name: tool.name,
        category: tool.category,
      });
    }

    return available.sort((a, b) => a.name.localeCompare(b.name));
  },
});

/**
 * Authenticated catalog listing with full details for participants only.
 */
export const listTools = query({
  args: {
    category: v.optional(v.string()),
    onlyAvailable: v.optional(v.boolean()),
    /** The current time, supplied by the client. See `lib/clock.ts`. */
    now: v.optional(v.number()),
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

    // The status is **derived** from the loans, not read from a stored
    // field. A tool can be lent now and reserved for later at the same
    // time, so one field cannot describe it — and a stored field goes stale
    // the moment a loan starts or ends.
    const now = queryNow(args.now);
    const listed: Array<{
      id: string;
      ownerId: string;
      name: string;
      category: string;
      condition: string | null;
      description: string | null;
      status: string;
      createdAt: number;
      updatedAt: number;
      isOwner: boolean;
    }> = [];

    for (const tool of tools) {
      const loans = await activeLoansForTool(ctx, tool._id);
      const status = deriveToolStatus(loans, now, tool.status);

      // The authenticated catalogue shows every listing together with its
      // availability, so a borrower can see that a tool exists but is
      // currently lent. `onlyAvailable` narrows it for callers that want
      // just the borrowable ones.
      if (args.onlyAvailable && status !== "available") {
        continue;
      }

      listed.push({
        id: tool._id,
        ownerId: tool.ownerId,
        name: tool.name,
        category: tool.category,
        condition: tool.condition ?? null,
        description: tool.description ?? null,
        status,
        createdAt: tool.createdAt,
        updatedAt: tool.updatedAt,
        isOwner: tool.ownerId === user._id,
      });
    }

    return listed.sort((a, b) => a.name.localeCompare(b.name));
  },
});

/**
 * Single tool detail.
 *
 * A description and condition are part of what a borrower needs in order to
 * decide, so they are visible to any authenticated user who can see the
 * tool — the same fields the authenticated catalogue returns. Only the owner
 * and admins see the owner id.
 */
export const getTool = query({
  args: {
    toolId: v.id("tools"),
    /** The current time, supplied by the client. See `lib/clock.ts`. */
    now: v.optional(v.number()),
  },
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
    // Derived from the loans, so it cannot go stale.
    const status = deriveToolStatus(
      await activeLoansForTool(ctx, tool._id),
      queryNow(args.now),
      tool.status,
    );

    // Consistent with the authenticated catalogue: every listing is
    // visible, with its availability. The owner id is only for the owner and
    // admins.
    return {
      id: tool._id,
      ownerId: isOwner || admin ? tool.ownerId : null,
      name: tool.name,
      category: tool.category,
      condition: tool.condition ?? null,
      description: tool.description ?? null,
      status,
      createdAt: tool.createdAt,
      updatedAt: tool.updatedAt,
      isOwner,
    };
  },
});

/** The signed-in user's own listings. */
export const listMyTools = query({
  args: {
    /** The current time, supplied by the client. See `lib/clock.ts`. */
    now: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const user = await requireUserForList(ctx);
    if (user === null) {
      return [];
    }
    const tools = await ctx.db
      .query("tools")
      .withIndex("by_owner", (q) => q.eq("ownerId", user._id))
      .collect();

    const now = queryNow(args.now);
    const mine: Array<{
      id: string;
      name: string;
      category: string;
      condition: string | null;
      description: string | null;
      status: string;
      createdAt: number;
    }> = [];

    for (const tool of tools) {
      mine.push({
        id: tool._id,
        name: tool.name,
        category: tool.category,
        condition: tool.condition ?? null,
        description: tool.description ?? null,
        // Derived from the loans, so it cannot go stale.
        status: deriveToolStatus(
          await activeLoansForTool(ctx, tool._id),
          now,
          tool.status,
        ),
        createdAt: tool.createdAt,
      });
    }

    return mine.sort((a, b) => b.createdAt - a.createdAt);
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

    // `createTool` is a mutation, not a subscription, so the server clock
    // is the right source here.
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

      // `lent` and `reserved` describe the relationship between a tool and a
      // loan. Letting a user set them by hand would let a lent tool be put
      // back to `available` while a loan is still running, producing
      // contradictory state. Those statuses are **derived** from the loans
      // instead; a user may only mark a tool available or unavailable.
      assertRule(
        args.status === "available" || args.status === "unavailable",
        "status_managed_by_loan",
        "The availability of a lent tool follows its loan. Only 'available' and 'unavailable' can be set manually.",
      );

      // The guard uses the status **derived from the loans**, ignoring the
      // manual flag: the manual flag is exactly what the user is changing
      // here, so it cannot also be what the guard reads. A tool whose loan
      // starts tomorrow is reserved, and marking it available would let
      // somebody book it for today.
      const status = deriveToolStatus(
        await activeLoansForTool(ctx, args.toolId),
        Date.now(),
      );

      assertRule(
        status === "available",
        "tool_on_loan",
        status === "lent"
          ? "This tool is on loan. Return it before changing its availability."
          : "This tool is already booked. Wait for the booking to pass before changing its availability.",
      );

      // Only `unavailable` is stored. `available` is the absence of a loan,
      // so it is derived too — storing it would leave a stale `unavailable`
      // behind if the owner later wanted the tool listed again.
      patch.status = args.status === "unavailable" ? "unavailable" : undefined;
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

    // Block deletion while the tool has open requests. Deleting it would
    // leave requests pointing at a tool that no longer exists, and the
    // lender would have no way to approve or decline them.
    const openRequests = await ctx.db
      .query("borrowRequests")
      .withIndex("by_tool", (q) => q.eq("toolId", args.toolId))
      .filter((q) =>
        q.or(
          q.eq(q.field("status"), "pending"),
          q.eq(q.field("status"), "approved"),
        ),
      )
      .first();
    assertRule(
      openRequests === null,
      "tool_has_open_requests",
      "This tool has open requests. Decline or cancel them before deleting the listing.",
    );

    await ctx.db.delete(args.toolId);
    return { ok: true };
  },
});

/**
 * Admin-only: every listing in the system, for moderation.
 */
export const listAllTools = query({
  args: {
    /** The current time, supplied by the client. See `lib/clock.ts`. */
    now: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    await requireAdminForRead(ctx);
    const tools = await ctx.db.query("tools").collect();
    const owners = new Map<string, string>();
    for (const tool of tools) {
      if (!owners.has(tool.ownerId)) {
        const owner = await ctx.db.get(tool.ownerId);
        owners.set(tool.ownerId, owner?.name ?? "Unknown");
      }
    }
    const now = queryNow(args.now);
    const all: Array<{
      id: string;
      ownerId: string;
      ownerName: string;
      name: string;
      category: string;
      status: string;
      createdAt: number;
    }> = [];

    for (const tool of tools) {
      all.push({
        id: tool._id,
        ownerId: tool.ownerId,
        ownerName: owners.get(tool.ownerId) ?? "Unknown",
        name: tool.name,
        category: tool.category,
        // Derived from the loans, so it cannot go stale.
        status: deriveToolStatus(
          await activeLoansForTool(ctx, tool._id),
          now,
          tool.status,
        ),
        createdAt: tool.createdAt,
      });
    }

    return all.sort((a, b) => b.createdAt - a.createdAt);
  },
});
