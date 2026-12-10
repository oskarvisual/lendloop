"use client";

import { useConvexAuth, useQuery } from "convex/react";

/**
 * Query a Convex function that requires authentication.
 *
 * A protected query must not run before Convex has fetched and validated the
 * Clerk token: the request would go out unauthenticated and the server would
 * reject it with "You must be signed in".
 *
 * `useConvexAuth()` reports when the token has been confirmed by the server.
 * Until then the query is skipped and the result is `undefined`, which the UI
 * renders as a loading state.
 *
 * The `"skip"` sentinel is the mechanism Convex provides for this; see
 * `OptionalRestArgsOrSkip` in the Convex client types.
 *
 * The arguments may also be the sentinel, which is how a caller waits for
 * something it does not have yet — the current minute, for instance. See
 * `useRoundedMinute`.
 */
export function useAuthedQuery<
  Query extends Parameters<typeof useQuery>[0],
  Args extends Record<string, unknown>,
>(
  query: Query,
  args: Args | "skip",
) {
  const { isLoading, isAuthenticated } = useConvexAuth();

  const skip = isLoading || !isAuthenticated || args === "skip";

  return useQuery(
    query as never,
    (skip ? "skip" : args) as never,
  ) as ReturnType<typeof useQuery<Query>>;
}
