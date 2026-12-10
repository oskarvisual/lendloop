import { Suspense } from "react";
import { LoanDetail } from "./LoanDetail";

/**
 * Route shell.
 *
 * Next.js 16 requires `useParams()` in a Client Component to sit inside a
 * `<Suspense>` boundary, otherwise the route cannot be prerendered.
 */
export default function LoanDetailPage() {
  return (
    <Suspense fallback={<div className="mx-auto w-full max-w-3xl px-4 py-10" />}>
      <LoanDetail />
    </Suspense>
  );
}
