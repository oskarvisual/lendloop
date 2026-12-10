"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { useMutation } from "convex/react";
import { useAuthedQuery } from "@/hooks/useAuthedQuery";
import { useDefaultDateRange, useRoundedMinute } from "@/hooks/useRoundedMinute";
import { api } from "@convex/_generated/api";
import { Badge, Button, Card, EmptyState, PageHeading, Skeleton } from "@/components/ui";
import { StatusMessage } from "@/components/ConfirmDialog";
import { formatDate } from "@/lib/dates";
import { CATEGORY_LABELS, type ToolCategory } from "@convex/schema";


/**
 * Tool detail page with the borrow-request form.
 */
export function ToolDetail() {
  const params = useParams<{ toolId: string }>();
  const toolId = params.toolId as never;

  // The time is supplied by the client so the subscription re-runs when a
  // loan boundary is crossed. See `useRoundedMinute`.
  //
  // The time is `undefined` until the client has mounted, because reading
  // the clock during the prerender would bake an unstable value into the
  // static HTML. The query is skipped until the time is available.
  const now = useRoundedMinute();
  const tool = useAuthedQuery(
    api.tools.getTool,
    now === undefined ? "skip" : { toolId, now },
  );
  const createRequest = useMutation(api.requests.createRequest);

  // The dates are filled in on the client, after hydration. Reading the
  // clock during the render would be an unstable value in the prerender.
  //
  // The hook owns the defaults; the component only tracks what the user has
  // changed, so a default that arrives later does not overwrite an edit.
  const defaults = useDefaultDateRange();
  const [editedStart, setEditedStart] = useState<string | null>(null);
  const [editedEnd, setEditedEnd] = useState<string | null>(null);
  const startDate = editedStart ?? defaults.startDate;
  const endDate = editedEnd ?? defaults.endDate;
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{
    kind: "success" | "error";
    text: string;
  } | null>(null);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setFeedback(null);
    try {
      await createRequest({
        toolId,
        startDate,
        endDate,
        message: message || undefined,
      });
      setFeedback({
        kind: "success",
        text: "Request sent. The owner will review it.",
      });
      setMessage("");
    } catch (caught) {
      setFeedback({
        kind: "error",
        text: caught instanceof Error ? caught.message : "Something went wrong.",
      });
    } finally {
      setBusy(false);
    }
  }

  if (tool === undefined) {
    return (
      <div className="mx-auto w-full max-w-3xl px-4 py-10">
        <Skeleton className="h-64" />
      </div>
    );
  }

  if (tool === null) {
    return (
      <div className="mx-auto w-full max-w-3xl px-4 py-10">
        <EmptyState
          title="Tool not found"
          description="This listing is no longer available, or it is not one of yours."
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

  // A tool can be booked for several date ranges at once, so the *current*
  // availability does not decide whether a request is possible: a tool that
  // is lent now or reserved for next week can still be requested for a
  // range that does not overlap. The overlap is checked by the backend when
  // the request is created.
  //
  // What does block a request is the owner marking the tool unavailable —
  // that is a deliberate "not for lending at the moment", not a fact about
  // the dates.
  const canRequest = tool.status !== "unavailable" && !tool.isOwner;

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-10">
      <PageHeading
        title={tool.name}
        description={
          CATEGORY_LABELS[tool.category as ToolCategory] ?? tool.category
        }
        action={<Badge tone={tool.status as never}>{tool.status}</Badge>}
      />

      <div className="grid gap-6 md:grid-cols-2">
        <Card>
          <h2 className="text-sm font-semibold uppercase tracking-wide text-muted">
            Details
          </h2>
          <dl className="mt-3 space-y-2 text-sm">
            <div className="flex justify-between gap-4">
              <dt className="text-muted">Category</dt>
              <dd className="text-right">
                {CATEGORY_LABELS[tool.category as ToolCategory] ??
                  tool.category}
              </dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-muted">Condition</dt>
              <dd className="text-right">{tool.condition ?? "Not specified"}</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-muted">Listed</dt>
              <dd className="text-right">{formatDate(tool.createdAt)}</dd>
            </div>
          </dl>
          {tool.description ? (
            <p className="mt-4 border-t border-border pt-4 text-sm text-muted">
              {tool.description}
            </p>
          ) : null}
        </Card>

        <Card>
          <h2 className="text-sm font-semibold uppercase tracking-wide text-muted">
            Request to borrow
          </h2>

          {!tool.isOwner ? (
            <form onSubmit={submit} className="mt-4 space-y-4">
              {feedback ? (
                <StatusMessage kind={feedback.kind}>{feedback.text}</StatusMessage>
              ) : null}

              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block text-sm">
                  <span className="mb-1 block font-medium">From</span>
                  <input
                    type="date"
                    required
                    min={startDate || undefined}
                    value={startDate}
                    onChange={(event) => setEditedStart(event.target.value)}
                    className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm"
                  />
                </label>
                <label className="block text-sm">
                  <span className="mb-1 block font-medium">Until</span>
                  <input
                    type="date"
                    required
                    min={startDate}
                    value={endDate}
                    onChange={(event) => setEditedEnd(event.target.value)}
                    className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm"
                  />
                </label>
              </div>

              <label className="block text-sm">
                <span className="mb-1 block font-medium">Message (optional)</span>
                <textarea
                  value={message}
                  onChange={(event) => setMessage(event.target.value)}
                  maxLength={300}
                  rows={3}
                  placeholder="Tell the owner what you need it for."
                  className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm"
                />
              </label>

              <Button type="submit" disabled={busy || !canRequest}>
                {busy ? "Sending…" : "Send request"}
              </Button>
              {!canRequest ? (
                <p className="text-xs text-muted">
                  {tool.isOwner
                    ? "This is your listing — you can't request it."
                    : "The owner has marked this tool as unavailable."}
                </p>
              ) : null}
              {canRequest && tool.status !== "available" ? (
                <p className="text-xs text-muted">
                  This tool is {tool.status} right now. You can still request
                  it for dates that do not clash.
                </p>
              ) : null}
            </form>
          ) : (
            <p className="mt-4 text-sm text-muted">
              This is your listing. Manage incoming requests from the{" "}
              <Link
                href="/dashboard"
                className="font-medium text-brand hover:underline"
              >
                dashboard
              </Link>
              .
            </p>
          )}
        </Card>
      </div>
    </div>
  );
}
