import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx, MutationCtx } from "../_generated/server";

/**
 * The availability of a tool, derived from its loans.
 *
 * A tool can have **several** loans at once — a booking for next week and a
 * loan running right now — so a single stored field cannot describe it.
 * That is why the status is derived rather than stored: there is no way for
 * it to go stale.
 *
 * The rules:
 *
 *  - `lent`      — a loan is running: it has started and has not been
 *    returned.
 *  - `reserved`  — a loan exists but has not started yet.
 *  - `available` — no loan holds it.
 *
 * A tool the owner marked `unavailable` stays `unavailable`: that is a
 * deliberate choice by the owner, not a fact about the loans.
 */
export type DerivedToolStatus = "available" | "reserved" | "lent";

/**
 * Whether a loan still holds the tool.
 *
 * A loan holds the tool from its start date until it is **returned** — not
 * until its due date. The due date is when the loan *becomes overdue*, not
 * when the tool comes back: a borrower who keeps the tool past the due date
 * still has it. Marking the tool `available` at the due date would let
 * somebody else book a tool that is physically in the first borrower's
 * hands.
 *
 * Only a `returned` or `cancelled` loan releases the tool.
 */
export function loanHoldsTool(
  loan: Pick<Doc<"loans">, "status" | "startDate" | "dueDate">,
  now: number,
): "not-yet" | "held" | "released" {
  if (loan.status === "returned" || loan.status === "cancelled") {
    return "released";
  }
  if (loan.status !== "active" && loan.status !== "overdue") {
    return "released";
  }
  if (loan.startDate > now) {
    // A future booking: it does not hold the tool yet.
    return "not-yet";
  }
  // Started and not returned: the tool is in the borrower's hands, whether
  // or not it is overdue.
  return "held";
}

/**
 * Whether a loan blocks a requested date range.
 *
 * The rule has three cases, and the distinction between the last two matters:
 *
 *  - The loan has not started: it blocks only the range it covers.
 *  - The loan is running and is **not yet overdue**: it blocks the range it
 *    covers, but a later range is fine — the tool comes back at the end of
 *    the loan.
 *  - The loan is **overdue** and has not been returned: it blocks *every*
 *    range from its start onwards. We do not know when the tool comes back,
 *    so booking it for next month would be a promise nobody can keep.
 *
 * The last case is why the check cannot simply compare the requested range
 * with the loan's due date: an overdue loan's due date is in the past, so a
 * range comparison would let it be booked again.
 */
export function loanBlocksRange(
  loan: Pick<Doc<"loans">, "status" | "startDate" | "dueDate">,
  rangeStart: number,
  rangeEnd: number,
  now: number,
): boolean {
  const holds = loanHoldsTool(loan, now);

  if (holds === "released") {
    return false;
  }

  if (holds === "not-yet") {
    // A future booking: it blocks the range it covers.
    return loan.startDate <= rangeEnd && loan.dueDate >= rangeStart;
  }

  // The loan is running and has not been returned.
  const isOverdue = now > loan.dueDate;

  if (isOverdue) {
    // Nobody knows when the tool comes back, so every later range is
    // blocked.
    return loan.startDate <= rangeEnd;
  }

  // The loan is running but is not yet late. It blocks the range it covers;
  // a later range is fine because the tool comes back on time.
  return loan.startDate <= rangeEnd && loan.dueDate >= rangeStart;
}

/**
 * Derive a tool's availability from its loans.
 *
 * The precedence matters: a tool that is lent *now* is `lent`, even if it is
 * also reserved for later. The catalogue answers "can I borrow it right
 * now?", and the answer for a running loan is no.
 */
export function deriveToolStatus(
  loans: Array<
    Pick<Doc<"loans">, "status" | "startDate" | "dueDate">
  >,
  now: number,
  manualStatus?: string,
): DerivedToolStatus | "unavailable" {
  // An owner who marked the tool unavailable keeps it that way.
  if (manualStatus === "unavailable") {
    return "unavailable";
  }

  let reserved = false;

  for (const loan of loans) {
    const holds = loanHoldsTool(loan, now);

    if (holds === "released") {
      continue;
    }

    if (holds === "held") {
      // The loan is running: the tool is in the borrower's hands.
      return "lent";
    }

    // A future booking.
    reserved = true;
  }

  return reserved ? "reserved" : "available";
}

/**
 * The loans that currently hold a tool.
 *
 * Only `active` and `overdue` loans count: a returned or cancelled loan does
 * not hold the tool.
 */
export async function activeLoansForTool(
  ctx: QueryCtx | MutationCtx,
  toolId: Id<"tools">,
): Promise<Array<Pick<Doc<"loans">, "status" | "startDate" | "dueDate">>> {
  return ctx.db
    .query("loans")
    .withIndex("by_tool", (q) => q.eq("toolId", toolId))
    .filter((q) =>
      q.or(q.eq(q.field("status"), "active"), q.eq(q.field("status"), "overdue")),
    )
    .collect();
}

/**
 * Whether a tool is lent right now.
 *
 * "Right now" means the loan has started and has not been returned. The due
 * date does not matter: an overdue tool is still in the borrower's hands.
 */
export function isLentNow(
  loans: Array<Pick<Doc<"loans">, "status" | "startDate" | "dueDate">>,
  now: number,
): boolean {
  return loans.some((loan) => loanHoldsTool(loan, now) === "held");
}
