"use client";

import Link from "next/link";
import { useQuery } from "convex/react";
import { SignInButton, SignUpButton } from "@clerk/nextjs";
import { useState } from "react";
import { api } from "../../convex/_generated/api";
import { Badge, Button, Card, EmptyState, Skeleton } from "@/components/ui";
import { CATEGORY_LABELS, type ToolCategory } from "../../convex/schema";
import { useRoundedMinute } from "@/hooks/useRoundedMinute";

/**
 * Public landing page.
 *
 * Privacy note: `api.tools.listPublicTools` returns **only** the tool name
 * and category. Owner identity, descriptions, contact details and request
 * history are never sent to anonymous visitors.
 */
export default function LandingPage() {
  // The time is `undefined` until the client has mounted; the query waits
  // for it. See `useRoundedMinute`.
  const now = useRoundedMinute();
  const tools = useQuery(
    api.tools.listPublicTools,
    now === undefined ? "skip" : { now },
  );
  const [activeCategory, setActiveCategory] = useState<string | null>(null);

  const categories = Object.entries(CATEGORY_LABELS) as [
    ToolCategory,
    string,
  ][];

  // The filter runs over the already-fetched public list. No additional query
  // is issued, so there is no way for the filter to leak fields that the
  // public query does not return.
  const visibleTools = (tools ?? []).filter(
    (tool) => activeCategory === null || tool.category === activeCategory,
  );

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-12">
      <section className="mx-auto max-w-3xl text-center">
        <h1 className="text-4xl font-bold tracking-tight text-foreground sm:text-5xl">
          Borrow what you need.{" "}
          <span className="text-brand">Lend what you don&apos;t.</span>
        </h1>
        <p className="mx-auto mt-4 max-w-2xl text-lg text-muted">
          LendLoop is a community tool library. Find the drill you need for
          one weekend, or share the one sitting idle in your garage.
        </p>

        <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
          <SignInButton mode="modal">
            <Button>Sign in to lend or borrow</Button>
          </SignInButton>
          <SignUpButton mode="modal">
            <Button variant="secondary">Create an account</Button>
          </SignUpButton>
        </div>
      </section>

      <section className="mt-16">
        <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-xl font-semibold tracking-tight">
              Available now
            </h2>
            <p className="mt-1 text-sm text-muted">
              A public list of what&apos;s on offer. Sign in to see details
              and request a loan.
            </p>
          </div>
          <Link
            href="/dashboard"
            className="text-sm font-medium text-brand hover:underline"
          >
            Open the dashboard →
          </Link>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <CategoryChip
            label="All"
            active={activeCategory === null}
            onClick={() => setActiveCategory(null)}
          />
          {categories.map(([value, label]) => (
            <CategoryChip
              key={value}
              label={label}
              active={activeCategory === value}
              onClick={() => setActiveCategory(value)}
            />
          ))}
        </div>

        {tools === undefined ? (
          <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {Array.from({ length: 6 }).map((_, index) => (
              <Skeleton key={index} className="h-24" />
            ))}
          </div>
        ) : visibleTools.length === 0 ? (
          <div className="mt-6">
            <EmptyState
              title={
                activeCategory === null
                  ? "No tools listed yet"
                  : "Nothing in this category yet"
              }
              description="Be the first to lend something in your neighbourhood."
            />
          </div>
        ) : (
          <ul className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {visibleTools.map((tool) => (
              <li key={tool.id}>
                <Card className="h-full">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="font-medium text-foreground">{tool.name}</p>
                      <p className="mt-1 text-sm text-muted">
                        {CATEGORY_LABELS[tool.category as ToolCategory] ??
                          tool.category}
                      </p>
                    </div>
                    <Badge tone="available">Available</Badge>
                  </div>
                </Card>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function CategoryChip({
  label,
  active,
  onClick,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      aria-pressed={active}
      className={`rounded-full border px-3 py-1 text-sm transition-colors ${
        active
          ? "border-brand bg-brand text-white"
          : "border-border bg-surface text-foreground hover:bg-background"
      }`}
    >
      {label}
    </button>
  );
}
