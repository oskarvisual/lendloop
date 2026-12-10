"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { PageHeading } from "@/components/ui";
import { ToolForm } from "@/components/ToolForm";

/**
 * Publish a new listing.
 */
export default function NewListingPage() {
  const router = useRouter();

  return (
    <div className="mx-auto w-full max-w-2xl px-4 py-10">
      <PageHeading
        title="List a tool"
        description="Share something you own so neighbours can request to borrow it."
        action={
          <Link
            href="/dashboard"
            className="text-sm font-medium text-brand hover:underline"
          >
            ← Back to dashboard
          </Link>
        }
      />
      <ToolForm onSaved={(toolId) => router.push(`/tools/${toolId}`)} />
    </div>
  );
}
