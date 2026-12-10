import Link from "next/link";
import { EmptyState } from "@/components/ui";

/**
 * The 404 page.
 *
 * ## Why this file exists
 *
 * Without it, Next.js falls back to a **builtin** not-found component that
 * lives in `node_modules` and renders a complete HTML document of its own.
 * That fallback is not a registered entrypoint in the dev server, so the
 * router's lookup of `/_not-found/page` fails and the app reports:
 *
 * > Runtime PageNotFoundError — Cannot find module for page:
 * > route not found /_not-found/page
 *
 * Providing the file makes the fallback unnecessary: the route becomes a
 * real entrypoint, and the page is rendered inside the app's own layout, so
 * it looks like the rest of the site.
 *
 * It is also what the other pages already do for their own missing data —
 * the tool and loan pages render an `EmptyState` rather than throwing — so
 * this keeps the 404 consistent with them.
 *
 * It is a Server Component: it renders on the server and ships no
 * JavaScript of its own.
 */
export default function NotFound() {
  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-10">
      <EmptyState
        title="Page not found"
        description="That page does not exist. It may have been removed, or the link may be wrong."
        action={
          <Link
            href="/"
            className="text-sm font-medium text-brand hover:underline"
          >
            ← Back to the catalogue
          </Link>
        }
      />
    </div>
  );
}
