import { Suspense } from "react";
import { EditListing } from "./EditListing";

/**
 * Route shell.
 *
 * Next.js 16 requires `useParams()` in a Client Component to sit inside a
 * `<Suspense>` boundary, otherwise the route cannot be prerendered.
 */
export default function EditListingPage() {
  return (
    <Suspense fallback={<div className="mx-auto w-full max-w-2xl px-4 py-10" />}>
      <EditListing />
    </Suspense>
  );
}
