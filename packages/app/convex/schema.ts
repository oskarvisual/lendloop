import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

/**
 * Canonical tool categories. Kept as a literal union so that both the
 * validation layer and the UI can rely on a single source of truth.
 */
export const TOOL_CATEGORIES = [
  "power-tools",
  "hand-tools",
  "garden",
  "cleaning",
  "kitchen",
  "outdoor",
  "sports",
  "electronics",
  "other",
] as const;

export type ToolCategory = (typeof TOOL_CATEGORIES)[number];

/**
 * Normalisation is deliberately *not* case folding for the id itself, but we
 * keep a canonical display label so the UI never has to reformat.
 */
export const CATEGORY_LABELS: Record<ToolCategory, string> = {
  "power-tools": "Power tools",
  "hand-tools": "Hand tools",
  garden: "Garden",
  cleaning: "Cleaning",
  kitchen: "Kitchen",
  outdoor: "Outdoor",
  sports: "Sports",
  electronics: "Electronics",
  other: "Other",
};

export const TOOL_CONDITIONS = ["new", "excellent", "good", "fair"] as const;
export type ToolCondition = (typeof TOOL_CONDITIONS)[number];

export const TOOL_STATUSES = ["available", "reserved", "lent", "unavailable"] as const;
export type ToolStatus = (typeof TOOL_STATUSES)[number];

export const REQUEST_STATUSES = [
  "pending",
  "approved",
  "declined",
  "cancelled",
  "returned",
] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];

export const LOAN_STATUSES = ["active", "returned", "overdue", "cancelled"] as const;
export type LoanStatus = (typeof LOAN_STATUSES)[number];

export const USER_ROLES = ["user", "admin"] as const;
export type UserRole = (typeof USER_ROLES)[number];

export const ACTIVITY_TYPES = [
  "request.created",
  "request.approved",
  "request.declined",
  "request.cancelled",
  "request.returned",
  "loan.reminder_sent",
  "automation.failed",
] as const;
export type ActivityType = (typeof ACTIVITY_TYPES)[number];

export const ACTIVITY_STATUSES = ["pending", "success", "failed"] as const;
export type ActivityStatus = (typeof ACTIVITY_STATUSES)[number];

export default defineSchema({
  /**
   * Minimal mirror of the Clerk user. We deliberately store only what the
   * product needs and never expose email publicly.
   */
  users: defineTable({
    clerkId: v.string(),
    name: v.optional(v.string()),
    email: v.optional(v.string()),
    role: v.optional(v.union(v.literal("user"), v.literal("admin"))),
    trustedLender: v.optional(v.boolean()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_clerkId", ["clerkId"])
    .index("by_role", ["role"]),

  tools: defineTable({
    ownerId: v.id("users"),
    name: v.string(),
    category: v.string(),
    condition: v.optional(v.string()),
    description: v.optional(v.string()),
    status: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_owner", ["ownerId"])
    .index("by_category", ["category"])
    .index("by_status", ["status"]),

  borrowRequests: defineTable({
    toolId: v.id("tools"),
    borrowerId: v.id("users"),
    lenderId: v.id("users"),
    startDate: v.number(),
    endDate: v.number(),
    status: v.union(
      v.literal("pending"),
      v.literal("approved"),
      v.literal("declined"),
      v.literal("cancelled"),
      v.literal("returned"),
    ),
    message: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_tool", ["toolId"])
    .index("by_borrower", ["borrowerId"])
    .index("by_lender", ["lenderId"])
    .index("by_status", ["status"]),

  loans: defineTable({
    toolId: v.id("tools"),
    requestId: v.id("borrowRequests"),
    lenderId: v.id("users"),
    borrowerId: v.id("users"),
    startDate: v.number(),
    dueDate: v.number(),
    returnedAt: v.optional(v.number()),
    status: v.union(
      v.literal("active"),
      v.literal("returned"),
      v.literal("overdue"),
      v.literal("cancelled"),
    ),
    lastReminderAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_borrower", ["borrowerId"])
    .index("by_lender", ["lenderId"])
    .index("by_tool", ["toolId"])
    .index("by_status", ["status"])
    .index("by_dueDate", ["dueDate"]),

  /**
   * Bounded activity log scoped to a loan/request. The `idempotencyKey` is
   * unique so that n8n retries can never create duplicate activity rows.
   */
  automationActivity: defineTable({
    loanId: v.optional(v.id("loans")),
    requestId: v.optional(v.id("borrowRequests")),
    type: v.string(),
    status: v.union(v.literal("pending"), v.literal("success"), v.literal("failed")),
    idempotencyKey: v.string(),
    eventId: v.optional(v.string()),
    detail: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_loan", ["loanId"])
    .index("by_request", ["requestId"])
    .index("by_idempotencyKey", ["idempotencyKey"])
    .index("by_type", ["type"]),

  /**
   * Event ids that have already been accepted.
   *
   * The timestamp inside a signature limits how long a captured request stays
   * valid, but a request could still be replayed inside that window. Recording
   * the event id on first use turns the second delivery into a hard
   * rejection.
   *
   * Rows are pruned once their freshness window has passed.
   */
  seenEventIds: defineTable({
    eventId: v.string(),
    expiresAt: v.number(),
    createdAt: v.number(),
  })
    .index("by_eventId", ["eventId"])
    .index("by_expiresAt", ["expiresAt"]),

  /**
   * Events that have been handed to the automation layer.
   *
   * A claim is a **lease**: it is taken before the event is sent and released
   * again if the attempt fails, so a scheduled retry can take it. A lease that
   * expires without completing is recoverable, so a crashed attempt does not
   * strand the event.
   *
   * `state: "delivered"` is terminal — the event is never sent again.
   * `state: "failed"` is also terminal: the attempts were exhausted and the
   * failure was recorded. It exists so the sweeper stops re-driving an event
   * that has already given up.
   *
   * The event payload is stored **on the claim**. Without it, a sweeper that
   * finds an orphaned lease would know the event id but not what to send, so
   * the event could never be recovered.
   */
  deliveryClaims: defineTable({
    eventId: v.string(),
    state: v.optional(
      v.union(
        // `queued` — the event is recorded but no attempt owns it yet. The
        // payload is on disk before the delivery action runs, so an action
        // that dies before it claims the event cannot lose it.
        v.literal("queued"),
        v.literal("pending"),
        v.literal("delivered"),
        v.literal("released"),
        v.literal("failed"),
      ),
    ),
    attempt: v.optional(v.number()),
    /** Identifies the attempt that owns the lease. */
    leaseToken: v.optional(v.string()),
    claimedAt: v.optional(v.number()),
    /** When the lease expires and another attempt may take it. */
    expiresAt: v.optional(v.number()),
    /**
     * When the **lease** expires, as an absolute instant.
     *
     * `expiresAt` is the lease expiry too, but it is rewritten to `now` when
     * the lease is released, so it cannot be used to find the *expired*
     * leases. This field is only ever the lease expiry, which is what makes
     * the `by_state_and_leaseExpiry` index usable: the sweeper seeks
     * straight to the expired leases instead of scanning the first N
     * pending ones and filtering them in memory.
     */
    leaseExpiresAt: v.optional(v.number()),
    completedAt: v.optional(v.number()),
    /** The event to deliver, so an orphaned lease can be recovered. */
    event: v.optional(v.any()),
    /** Set when the attempts were exhausted, so the sweeper stops. */
    gaveUpAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.optional(v.number()),
  })
    .index("by_eventId", ["eventId"])
    .index("by_state", ["state"])
    // Lets the sweeper seek straight to the leases that have expired,
    // instead of reading the first N pending claims and filtering them in
    // memory — which used to hide an expired claim behind a batch of live
    // ones.
    .index("by_state_and_leaseExpiry", ["state", "leaseExpiresAt"]),

  /**
   * Results of completed automation operations.
   *
   * Keyed by the operation's idempotency key. A caller that repeats a
   * request gets the stored result back instead of a conflict, so a lost
   * response does not turn into a failed operation.
   */
  operationResults: defineTable({
    idempotencyKey: v.string(),
    eventId: v.optional(v.string()),
    status: v.number(),
    response: v.optional(v.string()),
    expiresAt: v.number(),
    createdAt: v.number(),
  })
    .index("by_idempotencyKey", ["idempotencyKey"])
    .index("by_expiresAt", ["expiresAt"]),
});
