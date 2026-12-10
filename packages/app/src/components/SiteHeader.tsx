"use client";

import Link from "next/link";
import { Authenticated, Unauthenticated, useConvexAuth } from "convex/react";
import { SignInButton, SignUpButton, UserButton } from "@clerk/nextjs";
import { useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";

/**
 * Site header. Uses `useConvexAuth` (not Clerk's `useAuth`) because Convex
 * needs to have fetched and validated the auth token before protected
 * queries are safe to run.
 */
export function SiteHeader() {
  const { isAuthenticated } = useConvexAuth();
  // `"skip"` tells Convex not to run the query until the auth token has been
  // fetched and validated by Convex.
  const me = useQuery(api.users.me, isAuthenticated ? {} : "skip");

  return (
    <header className="border-b border-border bg-surface">
      <div className="mx-auto flex w-full max-w-6xl items-center justify-between gap-4 px-4 py-3">
        <Link href="/" className="flex items-center gap-2">
          <span className="grid h-8 w-8 place-items-center rounded-lg bg-brand text-sm font-bold text-white">
            LL
          </span>
          <span className="text-lg font-semibold tracking-tight">LendLoop</span>
        </Link>

        <nav className="flex items-center gap-2">
          <Authenticated>
            <Link
              href="/dashboard"
              className="rounded-lg px-3 py-2 text-sm font-medium text-foreground hover:bg-background"
            >
              Dashboard
            </Link>
            {me?.isAdmin ? (
              <Link
                href="/admin"
                className="rounded-lg px-3 py-2 text-sm font-medium text-foreground hover:bg-background"
              >
                Admin
              </Link>
            ) : null}
            <UserButton />
          </Authenticated>
          <Unauthenticated>
            <SignInButton mode="modal">
              <button className="rounded-lg bg-brand px-4 py-2 text-sm font-medium text-white hover:bg-brand-dark">
                Sign in to lend or borrow
              </button>
            </SignInButton>
            <SignUpButton mode="modal">
              <button className="rounded-lg px-3 py-2 text-sm font-medium text-foreground hover:bg-background">
                Create account
              </button>
            </SignUpButton>
          </Unauthenticated>
        </nav>
      </div>
    </header>
  );
}
