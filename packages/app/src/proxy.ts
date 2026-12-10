import { clerkMiddleware } from "@clerk/nextjs/server";

/**
 * Next.js 16 renamed the `middleware` file convention to `proxy`.
 * `clerkMiddleware()` returns a `NextMiddleware`, and `NextProxy` is an alias
 * of `NextMiddleware` in this Next.js version, so the handler works as-is.
 *
 * Note: Proxy is an *optimistic* check only. Every private Convex function
 * independently verifies the Clerk identity server-side, so authorization
 * never depends on this layer.
 */
export default clerkMiddleware();

export const config = {
  matcher: [
    // Skip Next.js internals and static files unless found in search params.
    "/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    // Always run for API routes.
    "/(api|trpc)(.*)",
  ],
};
