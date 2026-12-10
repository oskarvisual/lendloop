"use client";

import { ReactNode } from "react";
import { ConvexProvider, ConvexReactClient } from "convex/react";
import { ConvexProviderWithClerk } from "convex/react-clerk";
import { useAuth } from "@clerk/nextjs";

/**
 * The Convex URL.
 *
 * It is read lazily rather than at module scope. A module-scope `throw` would
 * take down **every** route — including `/_not-found`, which inherits the
 * root layout — so a missing environment variable turned a 404 into a 500
 * and the app reported "Cannot find module for page".
 *
 * The client is created on first use instead, so the error only reaches the
 * pages that actually need Convex.
 */
function convexUrl(): string | undefined {
  return process.env.NEXT_PUBLIC_CONVEX_URL;
}

/**
 * The Convex client, created once per browser session.
 *
 * `NEXT_PUBLIC_*` variables are inlined at build time, so the check is a
 * constant in the bundle rather than a runtime lookup.
 */
let client: ConvexReactClient | undefined;

function getClient(): ConvexReactClient | undefined {
  if (client) {
    return client;
  }
  const url = convexUrl();
  if (!url) {
    return undefined;
  }
  client = new ConvexReactClient(url);
  return client;
}

export default function ConvexClientProvider({
  children,
}: {
  children: ReactNode;
}) {
  const convex = getClient();

  if (!convex) {
    // Without a Convex deployment there is nothing to read or write. The
    // page still renders — the static parts of the app work — and the
    // problem is reported instead of being hidden behind a module error.
    //
    // The plain provider is still mounted, so the components that call
    // `useConvexAuth()` — the site header — find their context and simply
    // report that nobody is signed in.
    return (
      <ConvexProvider client={new ConvexReactClient("http://127.0.0.1:1")}>
        {children}
        <div
          role="alert"
          className="border-t border-border bg-surface px-4 py-3 text-sm text-muted"
        >
          <strong className="font-medium text-foreground">
            NEXT_PUBLIC_CONVEX_URL is not set.
          </strong>{" "}
          Copy <code>packages/n8n/.env.example</code> to{" "}
          <code>.env.local</code> in the repository root and run{" "}
          <code>npm run setup</code>.
        </div>
      </ConvexProvider>
    );
  }

  return (
    <ConvexProviderWithClerk client={convex} useAuth={useAuth}>
      {children}
    </ConvexProviderWithClerk>
  );
}
