"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useAuthedQuery } from "@/hooks/useAuthedQuery";
import { useRoundedMinute } from "@/hooks/useRoundedMinute";
import { api } from "@convex/_generated/api";
import { EmptyState, PageHeading, Skeleton } from "@/components/ui";
import { ToolForm } from "@/components/ToolForm";

/**
 * Edit an existing listing.
 */
export function EditListing() {
  const params = useParams<{ toolId: string }>();
  const router = useRouter();
  const toolId = params.toolId as never;

  // The time is `undefined` until the client has mounted; the query waits
  // for it. See `useRoundedMinute`.
  const now = useRoundedMinute();
  const tool = useAuthedQuery(
    api.tools.getTool,
    now === undefined ? "skip" : { toolId, now },
  );

  if (tool === undefined) {
    return (
      <div className="mx-auto w-full max-w-2xl px-4 py-10">
        <Skeleton className="h-96" />
      </div>
    );
  }

  if (tool === null) {
    return (
      <div className="mx-auto w-full max-w-2xl px-4 py-10">
        <EmptyState
          title="Listing not found"
          description="This listing does not exist, or it is not one of yours."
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

  if (!tool.isOwner) {
    return (
      <div className="mx-auto w-full max-w-2xl px-4 py-10">
        <EmptyState
          title="This is not your listing"
          description="Only the owner can edit a listing."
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
    <div className="mx-auto w-full max-w-2xl px-4 py-10">
      <PageHeading
        title="Edit listing"
        description={tool.name}
        action={
          <Link
            href="/dashboard"
            className="text-sm font-medium text-brand hover:underline"
          >
            ← Back to dashboard
          </Link>
        }
      />
      <ToolForm
        // Remounting the form when the listing changes keeps the local
        // state in step without an effect.
        key={tool.id}
        tool={{
          id: tool.id,
          name: tool.name,
          category: tool.category,
          condition: tool.condition,
          description: tool.description,
        }}
        onSaved={() => router.push("/dashboard")}
      />
    </div>
  );
}
