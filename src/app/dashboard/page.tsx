"use client";

import Link from "next/link";
import { useState } from "react";
import { useMutation } from "convex/react";
import { useAuthedQuery } from "@/hooks/useAuthedQuery";
import { useRoundedMinute } from "@/hooks/useRoundedMinute";
import { api } from "@convex/_generated/api";
import { Badge, Button, Card, EmptyState, PageHeading, Skeleton } from "@/components/ui";
import { ConfirmDialog, StatusMessage } from "@/components/ConfirmDialog";
import { formatDate } from "@/lib/dates";
import { CATEGORY_LABELS, type ToolCategory } from "@convex/schema";

/**
 * Authenticated dashboard.
 *
 * Views:
 *  - Catalog (all tools, filterable by category)
 *  - My listings
 *  - My requests
 *  - Incoming requests
 *  - My active loans
 */
export default function DashboardPage() {
  const [tab, setTab] = useState<Tab>("catalog");

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-10">
      <PageHeading
        title="Dashboard"
        description="Publish tools, request loans, and manage the ones already in motion."
      />

      <nav className="mb-6 flex flex-wrap gap-2 border-b border-border pb-3">
        {TABS.map(({ value, label }) => (
          <button
            key={value}
            onClick={() => setTab(value)}
            aria-current={tab === value ? "page" : undefined}
            className={`rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${
              tab === value
                ? "bg-brand text-white"
                : "text-foreground hover:bg-surface"
            }`}
          >
            {label}
          </button>
        ))}
      </nav>

      {tab === "catalog" ? <CatalogView /> : null}
      {tab === "listings" ? <MyListingsView /> : null}
      {tab === "requests" ? <MyRequestsView /> : null}
      {tab === "incoming" ? <IncomingRequestsView /> : null}
      {tab === "loans" ? <MyLoansView /> : null}
    </div>
  );
}

type Tab = "catalog" | "listings" | "requests" | "incoming" | "loans";

const TABS: { value: Tab; label: string }[] = [
  { value: "catalog", label: "Browse tools" },
  { value: "listings", label: "My listings" },
  { value: "requests", label: "My requests" },
  { value: "incoming", label: "Incoming requests" },
  { value: "loans", label: "My loans" },
];

function categoryLabel(category: string): string {
  return CATEGORY_LABELS[category as ToolCategory] ?? category;
}


/* -------------------------------------------------------------------------- */
/* Catalog                                                                     */
/* -------------------------------------------------------------------------- */

function CatalogView() {
  const [category, setCategory] = useState<string | undefined>(undefined);
  // The time is supplied by the client so the subscription re-runs when a
  // loan boundary is crossed. See `useRoundedMinute`.
  // The time is `undefined` until the client has mounted; the query waits
  // for it. See `useRoundedMinute`.
  const now = useRoundedMinute();
  const tools = useAuthedQuery(
    api.tools.listTools,
    now === undefined
      ? "skip"
      : category === undefined
        ? { now }
        : { category, now },
  );

  return (
    <section>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <select
          value={category ?? ""}
          onChange={(event) =>
            setCategory(event.target.value || undefined)
          }
          aria-label="Filter by category"
          className="rounded-lg border border-border bg-surface px-3 py-2 text-sm"
        >
          <option value="">All categories</option>
          {Object.entries(CATEGORY_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <Link
          href="/dashboard/listings/new"
          className="rounded-lg bg-brand px-4 py-2 text-sm font-medium text-white hover:bg-brand-dark"
        >
          List a tool
        </Link>
      </div>

      {tools === undefined ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 6 }).map((_, index) => (
            <Skeleton key={index} className="h-32" />
          ))}
        </div>
      ) : tools.length === 0 ? (
        <EmptyState
          title="No tools match"
          description="Try a different category, or be the first to list something."
        />
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {tools.map((tool) => (
            <li key={tool.id}>
              <Card className="flex h-full flex-col">
                <div className="flex items-start justify-between gap-3">
                  <Link
                    href={`/tools/${tool.id}`}
                    className="font-medium text-foreground hover:text-brand hover:underline"
                  >
                    {tool.name}
                  </Link>
                  <Badge tone={tool.status as never}>{tool.status}</Badge>
                </div>
                <p className="mt-1 text-sm text-muted">
                  {categoryLabel(tool.category)}
                  {tool.condition ? ` · ${tool.condition}` : ""}
                </p>
                {tool.description ? (
                  <p className="mt-3 line-clamp-3 flex-1 text-sm text-muted">
                    {tool.description}
                  </p>
                ) : (
                  <div className="flex-1" />
                )}
                <div className="mt-4">
                  <Link
                    href={`/tools/${tool.id}`}
                    className="text-sm font-medium text-brand hover:underline"
                  >
                    View details →
                  </Link>
                </div>
              </Card>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/* My listings                                                                 */
/* -------------------------------------------------------------------------- */

function MyListingsView() {
  // The time is `undefined` until the client has mounted; the query waits
  // for it. See `useRoundedMinute`.
  const now = useRoundedMinute();
  const tools = useAuthedQuery(
    api.tools.listMyTools,
    now === undefined ? "skip" : { now },
  );
  const deleteTool = useMutation(api.tools.deleteTool);
  const [pendingDelete, setPendingDelete] = useState<{
    id: string;
    name: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{
    kind: "success" | "error";
    text: string;
  } | null>(null);

  async function confirmDelete() {
    if (pendingDelete === null) return;
    setBusy(true);
    setFeedback(null);
    try {
      await deleteTool({ toolId: pendingDelete.id as never });
      setFeedback({
        kind: "success",
        text: `“${pendingDelete.name}” was deleted.`,
      });
      setPendingDelete(null);
    } catch (caught) {
      setFeedback({
        kind: "error",
        text: caught instanceof Error ? caught.message : "Something went wrong.",
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <Link
          href="/dashboard/listings/new"
          className="inline-block rounded-lg bg-brand px-4 py-2 text-sm font-medium text-white hover:bg-brand-dark"
        >
          List a tool
        </Link>
        {feedback ? (
          <StatusMessage kind={feedback.kind}>{feedback.text}</StatusMessage>
        ) : null}
      </div>

      {tools === undefined ? (
        <Skeleton className="h-40" />
      ) : tools.length === 0 ? (
        <EmptyState
          title="You haven't listed anything yet"
          description="Publish a tool and neighbours can request to borrow it."
        />
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2">
          {tools.map((tool) => (
            <li key={tool.id}>
              <Card>
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="font-medium">{tool.name}</p>
                    <p className="mt-1 text-sm text-muted">
                      {categoryLabel(tool.category)}
                    </p>
                  </div>
                  <Badge tone={tool.status as never}>{tool.status}</Badge>
                </div>
                {tool.description ? (
                  <p className="mt-3 text-sm text-muted">{tool.description}</p>
                ) : null}
                <p className="mt-3 text-xs text-muted">
                  Listed {formatDate(tool.createdAt)}
                </p>
                <div className="mt-4 flex flex-wrap gap-2 border-t border-border pt-3">
                  <Link
                    href={`/dashboard/listings/${tool.id}/edit`}
                    className="rounded-lg border border-border px-3 py-1.5 text-sm font-medium hover:bg-background"
                  >
                    Edit
                  </Link>
                  <button
                    onClick={() =>
                      setPendingDelete({ id: tool.id, name: tool.name })
                    }
                    className="rounded-lg border border-red-200 px-3 py-1.5 text-sm font-medium text-red-700 hover:bg-red-50"
                  >
                    Delete
                  </button>
                </div>
              </Card>
            </li>
          ))}
        </ul>
      )}

      <ConfirmDialog
        open={pendingDelete !== null}
        title="Delete this listing?"
        description={
          pendingDelete
            ? `“${pendingDelete.name}” will be removed. Loans and open requests are kept, so a listing with an open request cannot be deleted until it is closed.`
            : undefined
        }
        confirmLabel="Delete"
        destructive
        busy={busy}
        onConfirm={confirmDelete}
        onCancel={() => setPendingDelete(null)}
      />
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/* My requests / incoming / loans                                              */
/* -------------------------------------------------------------------------- */

function MyRequestsView() {
  const requests = useAuthedQuery(api.requests.listMyRequests, {});

  if (requests === undefined) return <Skeleton className="h-40" />;
  if (requests.length === 0) {
    return (
      <EmptyState
        title="No requests yet"
        description="Browse the catalog and request a tool you need."
      />
    );
  }

  return (
    <ul className="grid gap-3">
      {requests.map((request) => (
        <li key={request.id}>
          <Card>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="font-medium">{request.toolName}</p>
                <p className="mt-1 text-sm text-muted">
                  {formatDate(request.startDate)} → {formatDate(request.endDate)}
                </p>
                {request.message ? (
                  <p className="mt-2 text-sm text-muted">“{request.message}”</p>
                ) : null}
              </div>
              <Badge tone={request.status as never}>{request.status}</Badge>
            </div>
          </Card>
        </li>
      ))}
    </ul>
  );
}

function IncomingRequestsView() {
  const requests = useAuthedQuery(api.requests.listIncomingRequests, {});
  const approve = useMutation(api.requests.approveRequest);
  const decline = useMutation(api.requests.declineRequest);
  const [pendingAction, setPendingAction] = useState<
    { kind: "approve" | "decline"; requestId: string; toolName: string } | null
  >(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function runAction() {
    if (pendingAction === null) return;
    setBusy(true);
    setError(null);
    try {
      if (pendingAction.kind === "approve") {
        await approve({ requestId: pendingAction.requestId as never });
      } else {
        await decline({ requestId: pendingAction.requestId as never });
      }
      setPendingAction(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Something went wrong.");
    } finally {
      setBusy(false);
    }
  }

  if (requests === undefined) return <Skeleton className="h-40" />;

  return (
    <>
      {error ? <StatusMessage kind="error">{error}</StatusMessage> : null}

      {requests.length === 0 ? (
        <EmptyState
          title="No incoming requests"
          description="Requests for your tools will appear here."
        />
      ) : (
        <ul className="grid gap-3">
          {requests.map((request) => (
            <li key={request.id}>
              <Card>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="font-medium">{request.toolName}</p>
                    <p className="mt-1 text-sm text-muted">
                      {formatDate(request.startDate)} →{" "}
                      {formatDate(request.endDate)}
                    </p>
                    {request.message ? (
                      <p className="mt-2 text-sm text-muted">
                        “{request.message}”
                      </p>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge tone={request.status as never}>{request.status}</Badge>
                    {request.status === "pending" ? (
                      <>
                        <Button
                          size="sm"
                          onClick={() =>
                            setPendingAction({
                              kind: "approve",
                              requestId: request.id,
                              toolName: request.toolName,
                            })
                          }
                        >
                          Approve
                        </Button>
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() =>
                            setPendingAction({
                              kind: "decline",
                              requestId: request.id,
                              toolName: request.toolName,
                            })
                          }
                        >
                          Decline
                        </Button>
                      </>
                    ) : null}
                  </div>
                </div>
              </Card>
            </li>
          ))}
        </ul>
      )}

      <ConfirmDialog
        open={pendingAction !== null}
        title={
          pendingAction?.kind === "approve" ? "Approve this request?" : "Decline this request?"
        }
        description={
          pendingAction
            ? pendingAction.kind === "approve"
              ? `Approving creates a loan for “${pendingAction.toolName}” and marks the tool as lent.`
              : `Declining will let the borrower know you can't lend “${pendingAction.toolName}”.`
            : undefined
        }
        confirmLabel={pendingAction?.kind === "approve" ? "Approve" : "Decline"}
        destructive={pendingAction?.kind === "decline"}
        busy={busy}
        onConfirm={runAction}
        onCancel={() => setPendingAction(null)}
      />
    </>
  );
}

function MyLoansView() {
  const loans = useAuthedQuery(api.loans.listMyLoans, {});
  const markReturned = useMutation(api.loans.markReturned);
  const [pendingLoan, setPendingLoan] = useState<{
    id: string;
    toolName: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function confirmReturn() {
    if (pendingLoan === null) return;
    setBusy(true);
    setError(null);
    try {
      await markReturned({ loanId: pendingLoan.id as never });
      setPendingLoan(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Something went wrong.");
    } finally {
      setBusy(false);
    }
  }

  if (loans === undefined) return <Skeleton className="h-40" />;

  return (
    <>
      {error ? <StatusMessage kind="error">{error}</StatusMessage> : null}

      {loans.length === 0 ? (
        <EmptyState
          title="No active loans"
          description="Approved requests turn into loans you can track here."
        />
      ) : (
        <ul className="grid gap-3">
          {loans.map((loan) => (
            <li key={loan.id}>
              <Card>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <Link
                      href={`/loans/${loan.id}`}
                      className="font-medium hover:text-brand hover:underline"
                    >
                      {loan.toolName}
                    </Link>
                    <p className="mt-1 text-sm text-muted">
                      Due {formatDate(loan.dueDate)}
                    </p>
                    {loan.lastReminderAt ? (
                      <p className="mt-1 text-xs text-muted">
                        Reminder sent {formatDate(loan.lastReminderAt)}
                      </p>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge tone={loan.status as never}>{loan.status}</Badge>
                    {loan.status === "active" || loan.status === "overdue" ? (
                      <Button
                        size="sm"
                        onClick={() =>
                          setPendingLoan({
                            id: loan.id,
                            toolName: loan.toolName,
                          })
                        }
                      >
                        Mark returned
                      </Button>
                    ) : null}
                  </div>
                </div>
              </Card>
            </li>
          ))}
        </ul>
      )}

      <ConfirmDialog
        open={pendingLoan !== null}
        title="Mark this loan as returned?"
        description={
          pendingLoan
            ? `Confirm that you handed “${pendingLoan.toolName}” back. The tool becomes available again.`
            : undefined
        }
        confirmLabel="Mark returned"
        busy={busy}
        onConfirm={confirmReturn}
        onCancel={() => setPendingLoan(null)}
      />
    </>
  );
}
