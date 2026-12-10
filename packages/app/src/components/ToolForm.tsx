"use client";

import { useState } from "react";
import { useMutation } from "convex/react";
import { api } from "@convex/_generated/api";
import { Button, Card } from "@/components/ui";
import { StatusMessage } from "@/components/ConfirmDialog";
import { CATEGORY_LABELS, TOOL_CONDITIONS } from "@convex/schema";

/**
 * Edit a listing.
 *
 * The form is shared by the "new listing" page and the "edit listing" page:
 * both collect the same fields, and both are validated and normalised by
 * Convex.
 *
 * `tool` is omitted when creating a listing and supplied when editing one.
 * The caller gives the form a `key` derived from the listing, so the local
 * state starts from the listing's values without an effect.
 */
export function ToolForm({
  tool,
  onSaved,
}: {
  tool?: {
    id: string;
    name: string;
    category: string;
    condition: string | null;
    description: string | null;
  };
  onSaved?: (toolId: string) => void;
}) {
  const createTool = useMutation(api.tools.createTool);
  const updateTool = useMutation(api.tools.updateTool);

  const [name, setName] = useState(tool?.name ?? "");
  const [category, setCategory] = useState(tool?.category ?? "");
  const [condition, setCondition] = useState(tool?.condition ?? "");
  const [description, setDescription] = useState(tool?.description ?? "");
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
      if (tool) {
        await updateTool({
          toolId: tool.id as never,
          name,
          category,
          condition: condition || undefined,
          description: description || undefined,
        });
        setFeedback({ kind: "success", text: "Listing updated." });
        onSaved?.(tool.id);
      } else {
        const { toolId } = await createTool({
          name,
          category,
          condition: condition || undefined,
          description: description || undefined,
        });
        setFeedback({ kind: "success", text: "Published. Your listing is live." });
        onSaved?.(toolId);
      }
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
          {busy ? "Saving…" : tool ? "Save changes" : "Publish listing"}
        </Button>
      </form>
    </Card>
  );
}
