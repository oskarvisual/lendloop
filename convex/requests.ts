import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { requireUser, requireUserForRead, requireUserForList, isAdmin } from "./lib/auth";
import { RuleError, assertRule, normalizeText, validateDateRange } from "./lib/rules";
import { toolNameMap } from "./lib/toolNames";
import { loanTimezone } from "./lib/timezone";
import { startOfDay } from "./lib/dates";
import { emitEvent } from "./lib/events";
import { loanBlocksRange, loanHoldsTool } from "./lib/toolStatus";

const MESSAGE_MAX = 300;

/** Requests the signed-in user sent as a borrower. */
export const listMyRequests = query({
  args: {},
  handler: async (ctx) => {
    const user = await requireUserForList(ctx);
    if (user === null) {
      return [];
    }
    const requests = await ctx.db
      .query("borrowRequests")
      .withIndex("by_borrower", (q) => q.eq("borrowerId", user._id))
      .collect();

    const toolNames = await toolNameMap(ctx, requests.map((r) => r.toolId));

    return requests
      .map((request) => ({
        id: request._id,
        toolId: request.toolId,
        toolName: toolNames.get(request.toolId) ?? "Unknown tool",
        lenderId: request.lenderId,
        startDate: request.startDate,
        endDate: request.endDate,
        status: request.status,
        message: request.message ?? null,
        createdAt: request.createdAt,
        updatedAt: request.updatedAt,
      }))
      .sort((a, b) => b.createdAt - a.createdAt);
  },
});

/** Requests received for the signed-in user's own tools. */
export const listIncomingRequests = query({
  args: {},
  handler: async (ctx) => {
    const user = await requireUserForList(ctx);
    if (user === null) {
      return [];
    }
    const requests = await ctx.db
      .query("borrowRequests")
      .withIndex("by_lender", (q) => q.eq("lenderId", user._id))
      .collect();

    const toolNames = await toolNameMap(ctx, requests.map((r) => r.toolId));

    return requests
      .map((request) => ({
        id: request._id,
        toolId: request.toolId,
        toolName: toolNames.get(request.toolId) ?? "Unknown tool",
        borrowerId: request.borrowerId,
        startDate: request.startDate,
        endDate: request.endDate,
        status: request.status,
        message: request.message ?? null,
        createdAt: request.createdAt,
        updatedAt: request.updatedAt,
      }))
      .sort((a, b) => b.createdAt - a.createdAt);
  },
});

/** A single request, visible only to the two parties or an admin. */
export const getRequest = query({
  args: { requestId: v.id("borrowRequests") },
  handler: async (ctx, args) => {
    const user = await requireUserForRead(ctx);
    if (user === null) {
      return null;
    }
    const request = await ctx.db.get(args.requestId);
    if (request === null) {
      return null;
    }

    if (
      !isAdmin(user) &&
      user._id !== request.borrowerId &&
      user._id !== request.lenderId
    ) {
      // Not one of the parties: return `null` rather than confirming that the
      // request exists.
      return null;
    }

    const tool = await ctx.db.get(request.toolId);

    return {
      id: request._id,
      toolId: request.toolId,
      toolName: tool?.name ?? "Unknown tool",
      borrowerId: request.borrowerId,
      lenderId: request.lenderId,
      startDate: request.startDate,
      endDate: request.endDate,
      status: request.status,
      message: request.message ?? null,
      createdAt: request.createdAt,
      updatedAt: request.updatedAt,
    };
  },
});

/**
 * Create a borrow request.
 *
 * Rules:
 *  - you cannot borrow your own tool;
 *  - the tool must exist and be available;
 *  - the date range must be valid (ordered, not in the past, bounded).
 */
export const createRequest = mutation({
  args: {
    toolId: v.id("tools"),
    startDate: v.union(v.number(), v.string()),
    endDate: v.union(v.number(), v.string()),
    message: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);

    const tool = await ctx.db.get(args.toolId);
    if (tool === null) {
      throw new RuleError("not_found", "Tool not found.");
    }
    assertRule(
      tool.ownerId !== user._id,
      "own_tool",
      "You cannot borrow your own tool.",
    );

    // The owner may mark a tool unavailable — for example while it is being
    // repaired. The UI disables the request button in that case, but the
    // button is not a security boundary: the mutation has to check it too.
    assertRule(
      tool.status !== "unavailable",
      "tool_unavailable",
      "This tool is not available for borrowing.",
    );

    const range = validateDateRange(args.startDate, args.endDate, {
      timeZone: loanTimezone(),
    });
    if (!range.ok) {
      throw new RuleError("invalid_dates", dateErrorMessage(range.reason));
    }

    // A tool can be booked for several date ranges, as long as they do not
    // overlap. Two requests for the same weekend conflict; a request for
    // next month does not.
    //
    // Both existing bookings (loans) and open requests (pending or
    // approved) block the range.
    //
    // `startDate`/`endDate` are the start of the first day and the end of the
    // last day, so two adjacent ranges (one ending the 12th, the next
    // starting the 13th) do not overlap.
    const openLoans = await ctx.db
      .query("loans")
      .withIndex("by_tool", (q) => q.eq("toolId", args.toolId))
      .filter((q) =>
        q.or(
          q.eq(q.field("status"), "active"),
          q.eq(q.field("status"), "overdue"),
        ),
      )
      .collect();

    const openRequests = await ctx.db
      .query("borrowRequests")
      .withIndex("by_tool", (q) => q.eq("toolId", args.toolId))
      .filter((q) =>
        q.or(
          q.eq(q.field("status"), "pending"),
          q.eq(q.field("status"), "approved"),
        ),
      )
      .collect();

    const now = Date.now();

    const overlaps = (start: number, end: number) =>
      start <= range.endDate && end >= range.startDate;

    // A loan blocks a range according to `loanBlocksRange`.
    //
    // Comparing against the loan's due date would be wrong: an overdue loan
    // that has not been returned has a due date in the past, so a range
    // comparison would happily book the tool for next month while it is
    // still in the borrower's hands.
    const conflictingLoan = openLoans.find((loan) =>
      loanBlocksRange(loan, range.startDate, range.endDate, now),
    );
    assertRule(
      conflictingLoan === undefined,
      "request_conflict",
      conflictingLoan !== undefined &&
        loanHoldsTool(conflictingLoan, now) === "held"
        ? "This tool has not been returned yet, so it cannot be booked again."
        : "This tool is already booked for those dates.",
    );

    const conflictingRequest = openRequests.find((existing) =>
      overlaps(existing.startDate, existing.endDate),
    );
    assertRule(
      conflictingRequest === undefined,
      "request_conflict",
      "This tool already has a request for those dates.",
    );

    const requestId = await ctx.db.insert("borrowRequests", {
      toolId: args.toolId,
      borrowerId: user._id,
      lenderId: tool.ownerId,
      startDate: range.startDate,
      endDate: range.endDate,
      status: "pending",
      message: args.message ? normalizeText(args.message, MESSAGE_MAX) : undefined,
      createdAt: now,
      updatedAt: now,
    });

    // Notify the lender about the new request.
    await emitEvent(ctx, {
      type: "request.created",
      requestId,
      loanId: undefined,
      recipientId: tool.ownerId,
      actorId: user._id,
      toolName: tool.name,
      startDate: range.startDate,
      dueDate: range.endDate,
    });

    return { requestId };
  },
});

/**
 * The lender approves a pending request.
 *
 * This is the only path that creates a loan, and it flips the tool to `lent`.
 */
export const approveRequest = mutation({
  args: { requestId: v.id("borrowRequests") },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    const request = await ctx.db.get(args.requestId);
    if (request === null) {
      throw new RuleError("not_found", "Request not found.");
    }
    assertRule(
      request.lenderId === user._id,
      "forbidden",
      "Only the owner of the tool can approve this request.",
    );
    assertRule(
      request.status === "pending",
      "invalid_transition",
      "Only pending requests can be approved.",
    );

    const tool = await ctx.db.get(request.toolId);
    if (tool === null) {
      throw new RuleError("not_found", "Tool not found.");
    }

    // The request's range has to still be valid.
    //
    // A request can sit pending for a long time. If it was made for next
    // week and the lender gets to it in a fortnight, approving it would
    // create a loan that was overdue the moment it was born — and the
    // reminder workflow would then chase a borrower for a loan that never
    // had a useful delivery window.
    //
    // The request is not silently approved: the lender is told to ask the
    // borrower for new dates.
    assertRule(
      request.endDate >= startOfToday(),
      "request_expired",
      "This request's dates have passed. Ask the borrower for new dates before approving it.",
    );

    // Approving is a reservation of the tool for a date range. Another
    // loan may already exist for a *different* range — that is a legitimate
    // future booking — but not for an overlapping one.
    //
    // The check and the insert happen in the same transaction, so two
    // approvals racing on the same dates cannot both succeed.
    //
    // The two range conditions are combined with `q.and(...)`, **not** with
    // `&&`. A Convex `Expression` is a plain object, so `a && b` evaluates to
    // `b`: the first condition would be silently dropped and a future
    // booking would block an earlier, non-overlapping one.
    // The same rule as when the request was created: a loan blocks a range
    // from its start until it is **returned**. Comparing against the due
    // date would let an overdue, unreturned loan be approved for a later
    // range — the tool is still in the borrower's hands.
    const now = Date.now();
    const candidateLoans = await ctx.db
      .query("loans")
      .withIndex("by_tool", (q) => q.eq("toolId", request.toolId))
      .filter((q) =>
        q.or(
          q.eq(q.field("status"), "active"),
          q.eq(q.field("status"), "overdue"),
        ),
      )
      .collect();

    const overlapping = candidateLoans.find((loan) =>
      loanBlocksRange(loan, request.startDate, request.endDate, now),
    );
    assertRule(
      overlapping === undefined,
      "request_conflict",
      overlapping !== undefined &&
        loanHoldsTool(overlapping, now) === "held"
        ? "This tool has not been returned yet, so it cannot be booked again."
        : "This tool is already booked for those dates.",
    );

    const loanId = await ctx.db.insert("loans", {
      toolId: request.toolId,
      requestId: request._id,
      lenderId: request.lenderId,
      borrowerId: request.borrowerId,
      startDate: request.startDate,
      dueDate: request.endDate,
      status: "active",
      createdAt: now,
      updatedAt: now,
    });

    await ctx.db.patch(request._id, {
      status: "approved",
      updatedAt: now,
    });

    // The tool's status is **derived** from its loans at read time, so
    // there is nothing to write here. Writing it would leave a stale value
    // behind: a loan that starts tomorrow makes the tool `reserved`, and
    // nothing would flip it to `lent` when the day arrives.
    //
    // See `lib/toolStatus.ts`.

    // Notify the borrower that their request was approved.
    await emitEvent(ctx, {
      type: "request.approved",
      requestId: request._id,
      loanId,
      recipientId: request.borrowerId,
      actorId: user._id,
      toolName: tool.name,
      startDate: request.startDate,
      dueDate: request.endDate,
    });

    return { loanId };
  },
});

/**
 * The lender declines a pending request.
 */
export const declineRequest = mutation({
  args: { requestId: v.id("borrowRequests") },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    const request = await ctx.db.get(args.requestId);
    if (request === null) {
      throw new RuleError("not_found", "Request not found.");
    }
    assertRule(
      request.lenderId === user._id,
      "forbidden",
      "Only the owner of the tool can decline this request.",
    );
    assertRule(
      request.status === "pending",
      "invalid_transition",
      "Only pending requests can be declined.",
    );

    await ctx.db.patch(request._id, {
      status: "declined",
      updatedAt: Date.now(),
    });

    const tool = await ctx.db.get(request.toolId);

    await emitEvent(ctx, {
      type: "request.declined",
      requestId: request._id,
      loanId: undefined,
      recipientId: request.borrowerId,
      actorId: user._id,
      toolName: tool?.name,
    });

    return { ok: true };
  },
});

/**
 * The borrower cancels their own pending request.
 */
export const cancelRequest = mutation({
  args: { requestId: v.id("borrowRequests") },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    const request = await ctx.db.get(args.requestId);
    if (request === null) {
      throw new RuleError("not_found", "Request not found.");
    }
    assertRule(
      request.borrowerId === user._id,
      "forbidden",
      "Only the borrower can cancel this request.",
    );
    assertRule(
      request.status === "pending",
      "invalid_transition",
      "Only pending requests can be cancelled.",
    );

    await ctx.db.patch(request._id, {
      status: "cancelled",
      updatedAt: Date.now(),
    });

    const tool = await ctx.db.get(request.toolId);

    await emitEvent(ctx, {
      type: "request.cancelled",
      requestId: request._id,
      loanId: undefined,
      recipientId: request.lenderId,
      actorId: user._id,
      toolName: tool?.name,
    });

    return { ok: true };
  },
});

/* -------------------------------------------------------------------------- */
/* Helpers                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * The start of today, in the loan timezone.
 *
 * A request is expired once its last day is before today.
 */
function startOfToday(): number {
  return startOfDay(Date.now(), loanTimezone());
}

function dateErrorMessage(reason: string): string {
  switch (reason) {
    case "reversed":
      return "The end date must be on or after the start date.";
    case "too_long":
      return "The loan period is too long.";
    case "in_past":
      return "The start date cannot be in the past.";
    default:
      return "Invalid date range.";
  }
}
