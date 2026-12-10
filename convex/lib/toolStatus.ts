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
 *  - `lent`      — a loan is running *now* (`startDate <= now <= dueDate`).
 *  - `reserved`  — a loan exists but has not started yet.
 *  - `available` — no loan holds it.
 *
 * A tool the owner marked `unavailable` stays `unavailable`: that is a
 * deliberate choice by the owner, not a fact about the loans.
 */
export type DerivedToolStatus = "available" | "reserved" | "lent";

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
    if (loan.status !== "active") {
      // A returned, cancelled or overdue-but-closed loan does not hold the
      // tool. `overdue` loans are still active though — they are running
      // late, not finished.
      if (loan.status !== "overdue") {
        continue;
      }
    }

    if (loan.startDate <= now && now <= loan.dueDate) {
      // The loan is running right now.
      return "lent";
    }

    if (loan.startDate > now) {
      // A future booking.
      reserved = true;
    }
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
 * "Right now" means the loan window contains the current instant. The window
 * is inclusive of the return day (`dueDate` is the end of the last day).
 */
export function isLentNow(
  loans: Array<Pick<Doc<"loans">, "status" | "startDate" | "dueDate">>,
  now: number,
): boolean {
  return loans.some(
    (loan) =>
      (loan.status === "active" || loan.status === "overdue") &&
      loan.startDate <= now &&
      now <= loan.dueDate,
  );
}
