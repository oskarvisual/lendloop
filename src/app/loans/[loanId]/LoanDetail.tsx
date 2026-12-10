"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { useMutation } from "convex/react";
import { useAuthedQuery } from "@/hooks/useAuthedQuery";
import { api } from "@convex/_generated/api";
import { Badge, Button, Card, EmptyState, PageHeading, Skeleton } from "@/components/ui";
import { ConfirmDialog } from "@/components/ConfirmDialog";

function formatDate(timestamp: number): string {
  return new Date(timestamp).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

/**
 * Relative time, e.g. "2 days ago".
 */
function relativeTime(timestamp: number, now: number = Date.now()): string {
  const diff = now - timestamp;
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;

  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;

  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} day${days === 1 ? "" : "s"} ago`;

  const months = Math.floor(days / 30);
  return `${months} month${months === 1 ? "" : "s"} ago`;
}

/**
 * Loan detail, including the automation activity trail produced by n8n.
 */
export function LoanDetail() {
  const params = useParams<{ loanId: string }>();
  const loanId = params.loanId as never;

  const loan = useAuthedQuery(api.loans.getLoan, { loanId });
  const markReturned = useMutation(api.loans.markReturned);
  const [confirmOpen, setConfirmOpen] = useState(false);

  if (loan === undefined) {
    return (
      <div className="mx-auto w-full max-w-3xl px-4 py-10">
        <Skeleton className="h-64" />
      </div>
    );
  }

  if (loan === null) {
    return (
      <div className="mx-auto w-full max-w-3xl px-4 py-10">
        <EmptyState
          title="Loan not found"
          description="This loan does not exist, or it is not one of yours."
          action={
            <Link
              href="/dashboard"
              className="text-sm font-medium text-brand hover:underline"
            >
              ← Back to dashboard
            </Link>
          }
        />
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-10">
      <PageHeading
        title={loan.toolName}
        description={`Borrowed ${formatDate(loan.startDate)} · due ${formatDate(loan.dueDate)}`}
        action={<Badge tone={loan.status as never}>{loan.status}</Badge>}
      />

      <div className="grid gap-6 md:grid-cols-2">
        <Card>
          <h2 className="text-sm font-semibold uppercase tracking-wide text-muted">
            Loan
          </h2>
          <dl className="mt-3 space-y-2 text-sm">
            <div className="flex justify-between gap-4">
              <dt className="text-muted">Started</dt>
              <dd>{formatDate(loan.startDate)}</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-muted">Due</dt>
              <dd>{formatDate(loan.dueDate)}</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-muted">Returned</dt>
              <dd>
                {loan.returnedAt ? formatDate(loan.returnedAt) : "Not yet"}
              </dd>
            </div>
          </dl>

          {loan.status === "active" || loan.status === "overdue" ? (
            <Button className="mt-5" onClick={() => setConfirmOpen(true)}>
              Mark returned
            </Button>
          ) : null}
        </Card>

        <Card>
          <h2 className="text-sm font-semibold uppercase tracking-wide text-muted">
            Automation activity
          </h2>

          {loan.lastReminderAt ? (
            <p className="mt-3 text-sm text-muted">
              Reminder sent {relativeTime(loan.lastReminderAt)}
            </p>
          ) : null}

          {loan.activity.length === 0 ? (
            <p className="mt-3 text-sm text-muted">
              No automation activity recorded yet.
            </p>
          ) : (
            <ul className="mt-3 space-y-2">
              {loan.activity.map((entry) => (
                <li
                  key={entry.id}
                  className="flex items-start justify-between gap-3 border-b border-border pb-2 last:border-0 last:pb-0"
                >
                  <div>
                    <p className="text-sm font-medium">{entry.type}</p>
                    <p className="text-xs text-muted">
                      {relativeTime(entry.createdAt)}
                      {entry.detail ? ` · ${entry.detail}` : ""}
                    </p>
                  </div>
                  <Badge tone={entry.status as never}>{entry.status}</Badge>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <p className="mt-6 text-sm">
        <Link href="/dashboard" className="font-medium text-brand hover:underline">
          ← Back to dashboard
        </Link>
      </p>

      <ConfirmDialog
        open={confirmOpen}
        title="Mark this loan as returned?"
        description={`Confirm that “${loan.toolName}” has been handed back. The tool becomes available again.`}
        confirmLabel="Mark returned"
        onConfirm={async () => {
          await markReturned({ loanId });
          setConfirmOpen(false);
        }}
        onCancel={() => setConfirmOpen(false)}
      />
    </div>
  );
}
