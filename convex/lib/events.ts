import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import { buildEventId } from "./signing";

/**
 * The minimal event envelope handed to n8n.
 *
 * Data minimisation: it deliberately carries **no** email addresses, no tool
 * descriptions and no free-text messages. n8n only needs to know *who* to
 * notify (an opaque Convex user id), *what* happened and the identifiers it
 * needs to write back.
 */
export interface AutomationEvent {
  eventId: string;
  type: string;
  occurredAt: number;
  requestId?: Id<"borrowRequests">;
  loanId?: Id<"loans">;
  recipientId: Id<"users">;
  actorId?: Id<"users">;
  toolName?: string;
  startDate?: number;
  dueDate?: number;
}

/**
 * Build an automation event and schedule its delivery.
 *
 * The mutation cannot `fetch` (the default runtime only allows `fetch` in
 * actions), so the delivery is scheduled as an internal action with zero
 * delay. Scheduling from a mutation is atomic: if the mutation commits, the
 * delivery is guaranteed to be queued.
 *
 * The event id is derived from the entity ids so that retries are idempotent.
 */
export async function emitEvent(
  ctx: MutationCtx,
  input: {
    type: string;
    requestId?: Id<"borrowRequests">;
    loanId?: Id<"loans">;
    recipientId: Id<"users">;
    actorId?: Id<"users">;
    toolName?: string;
    startDate?: number;
    dueDate?: number;
  },
): Promise<void> {
  const occurredAt = Date.now();
  const eventId = buildEventId(
    input.type,
    input.requestId ?? "",
    input.loanId ?? "",
    String(input.recipientId),
  );

  const event: AutomationEvent = {
    eventId,
    type: input.type,
    occurredAt,
    recipientId: input.recipientId,
  };
  if (input.requestId) event.requestId = input.requestId;
  if (input.loanId) event.loanId = input.loanId;
  if (input.actorId) event.actorId = input.actorId;
  if (input.toolName) event.toolName = input.toolName;
  if (input.startDate !== undefined) event.startDate = input.startDate;
  if (input.dueDate !== undefined) event.dueDate = input.dueDate;

  // Record the event **before** scheduling its delivery.
  //
  // The delivery action creates the claim row when it starts. If the action
  // died before it got that far there would be no row, and the sweeper would
  // have nothing to recover: the event would be lost silently. Recording it
  // here — in the same mutation as the business change — puts the payload on
  // disk first, so the sweeper can always find it.
  //
  // This is in the same transaction as the business change, so either both
  // happen or neither does. There is no window in which the change is
  // committed but the event is not recorded.
  await ctx.runMutation(internal.deliveryClaims.recordPendingDelivery, {
    eventId: event.eventId,
    event,
  });

  await ctx.scheduler.runAfter(0, internal.delivery.deliverEvent, { event });

  // Make sure the delivery sweeper is running. It schedules its own next
  // run, so the chain has to be started once — but it is started from every
  // event emission so that it comes back up after a deployment restart.
  //
  // The check inside the mutation keeps this from starting a second chain.
  await ctx.runMutation(internal.deliverySweeper.ensureSweeperRunning, {});
}

/**
 * Insert (or update) an activity row keyed by a unique idempotency key.
 *
 * Re-running the same logical event updates the existing row instead of
 * creating a duplicate, which is what makes n8n retries safe.
 */
export async function recordActivity(
  ctx: MutationCtx,
  input: {
    type: string;
    status: "pending" | "success" | "failed";
    idempotencyKey: string;
    requestId?: Id<"borrowRequests">;
    loanId?: Id<"loans">;
    eventId?: string;
    detail?: string;
  },
): Promise<{ activityId: Id<"automationActivity">; duplicated: boolean }> {
  const existing = await ctx.db
    .query("automationActivity")
    .withIndex("by_idempotencyKey", (q) =>
      q.eq("idempotencyKey", input.idempotencyKey),
    )
    .unique();

  const now = Date.now();

  if (existing !== null) {
    await ctx.db.patch(existing._id, {
      status: input.status,
      detail: input.detail ?? existing.detail,
      updatedAt: now,
    });
    return { activityId: existing._id, duplicated: true };
  }

  const activityId = await ctx.db.insert("automationActivity", {
    requestId: input.requestId,
    loanId: input.loanId,
    type: input.type,
    status: input.status,
    idempotencyKey: input.idempotencyKey,
    eventId: input.eventId,
    detail: input.detail,
    createdAt: now,
    updatedAt: now,
  });

  return { activityId, duplicated: false };
}

/**
 * Loans whose due date has passed and that have not yet been returned.
 *
 * `dueDate` is the **end of the last valid day** (see `lib/dates.ts`), so a
 * loan due today is not overdue until tomorrow. Using a strict `<` here is
 * what makes the return day inclusive.
 *
 * Used by the daily reminder workflow.
 */
export async function listOverdueLoans(
  ctx: QueryCtx | MutationCtx,
  now: number = Date.now(),
): Promise<Array<Doc<"loans">>> {
  return ctx.db
    .query("loans")
    .withIndex("by_dueDate")
    .filter((q) => q.lt(q.field("dueDate"), now))
    .filter((q) =>
      q.or(q.eq(q.field("status"), "active"), q.eq(q.field("status"), "overdue")),
    )
    .collect();
}
