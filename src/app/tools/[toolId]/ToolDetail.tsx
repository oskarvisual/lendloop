"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { useMutation } from "convex/react";
import { useAuthedQuery } from "@/hooks/useAuthedQuery";
import { api } from "@convex/_generated/api";
import { Badge, Button, Card, EmptyState, PageHeading, Skeleton } from "@/components/ui";
import { StatusMessage } from "@/components/ConfirmDialog";
import { CATEGORY_LABELS, type ToolCategory } from "@convex/schema";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Today's date as `YYYY-MM-DD`, used as the minimum for date inputs. */
function todayInput(): string {
  return new Date().toISOString().slice(0, 10);
}

/** `today` plus `days`, as `YYYY-MM-DD`. */
function plusDaysInput(days: number): string {
  return new Date(Date.now() + days * DAY_MS).toISOString().slice(0, 10);
}

function formatDate(timestamp: number): string {
  return new Date(timestamp).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

/**
 * Tool detail page with the borrow-request form.
 */
export function ToolDetail() {
  const params = useParams<{ toolId: string }>();
  const toolId = params.toolId as never;

  const tool = useAuthedQuery(api.tools.getTool, { toolId });
  const createRequest = useMutation(api.requests.createRequest);

  const [startDate, setStartDate] = useState(todayInput);
  const [endDate, setEndDate] = useState(() => plusDaysInput(3));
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

  const canRequest = tool.status === "available" && !tool.isOwner;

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
                    min={todayInput()}
                    value={startDate}
                    onChange={(event) => setStartDate(event.target.value)}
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
                    onChange={(event) => setEndDate(event.target.value)}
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
                    : "This tool is not available right now."}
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
