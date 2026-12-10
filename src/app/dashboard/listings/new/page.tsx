"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useMutation } from "convex/react";
import { api } from "@convex/_generated/api";
import { Button, Card, PageHeading } from "@/components/ui";
import { StatusMessage } from "@/components/ConfirmDialog";
import { CATEGORY_LABELS, TOOL_CONDITIONS } from "@convex/schema";

/**
 * Form to publish a new tool listing.
 *
 * The server re-validates and normalises every field; this form only
 * improves the experience. Never rely on client-side validation for
 * correctness.
 */
export default function NewListingPage() {
  const router = useRouter();
  const createTool = useMutation(api.tools.createTool);

  const [name, setName] = useState("");
  const [category, setCategory] = useState("");
  const [condition, setCondition] = useState("");
  const [description, setDescription] = useState("");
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
      const { toolId } = await createTool({
        name,
        category,
        condition: condition || undefined,
        description: description || undefined,
      });
      setFeedback({ kind: "success", text: "Published. Your listing is live." });
      router.push(`/tools/${toolId}`);
    } catch (caught) {
      setFeedback({
        kind: "error",
        text: caught instanceof Error ? caught.message : "Something went wrong.",
      });
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto w-full max-w-2xl px-4 py-10">
      <PageHeading
        title="List a tool"
        description="Share something you own so neighbours can borrow it."
        action={
          <Link
            href="/dashboard"
            className="text-sm font-medium text-brand hover:underline"
          >
            ← Back to dashboard
          </Link>
        }
      />

      <Card>
        <form onSubmit={submit} className="space-y-4">
          {feedback ? (
            <StatusMessage kind={feedback.kind}>{feedback.text}</StatusMessage>
          ) : null}

          <label className="block text-sm">
            <span className="mb-1 block font-medium">Name</span>
            <input
              type="text"
              required
              minLength={3}
              maxLength={80}
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Cordless drill"
              className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm"
            />
          </label>

          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block text-sm">
              <span className="mb-1 block font-medium">Category</span>
              <select
                required
                value={category}
                onChange={(event) => setCategory(event.target.value)}
                className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm"
              >
                <option value="">Choose a category…</option>
                {Object.entries(CATEGORY_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>

            <label className="block text-sm">
              <span className="mb-1 block font-medium">Condition</span>
              <select
                value={condition}
                onChange={(event) => setCondition(event.target.value)}
                className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm"
              >
                <option value="">Not specified</option>
                {TOOL_CONDITIONS.map((value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <label className="block text-sm">
            <span className="mb-1 block font-medium">Description</span>
            <textarea
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              maxLength={500}
              rows={4}
              placeholder="What is it, what does it include, anything a borrower should know."
              className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm"
            />
          </label>

          <Button type="submit" disabled={busy}>
            {busy ? "Publishing…" : "Publish listing"}
          </Button>
        </form>
      </Card>
    </div>
  );
}
