import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx, MutationCtx } from "../_generated/server";
import { RuleError } from "./rules";
import { env } from "../_generated/server";

export type UserDoc = Doc<"users">;

/**
 * Resolve the current Clerk identity to a synced Convex user row.
 *
 * Every private function funnels through this helper, so authentication can
 * never be bypassed by accident.
 *
 * Provisioning a brand-new user requires a write, which a *query* cannot do.
 * Queries therefore require the user to already exist; the first mutation
 * they perform creates the row. `requireUserForMutation` handles that.
 */
export async function findUser(
  ctx: QueryCtx | MutationCtx,
): Promise<UserDoc | null> {
  const identity = await ctx.auth.getUserIdentity();
  if (identity === null) {
    throw new RuleError("unauthenticated", "You must be signed in.");
  }
  checkIssuerConfigured();

  return ctx.db
    .query("users")
    .withIndex("by_clerkId", (q) => q.eq("clerkId", identity.subject))
    .unique();
}

/**
 * Resolve the authenticated user, provisioning the row on first use.
 *
 * Only mutations may call this, because provisioning writes to the database.
 */
export async function requireUser(ctx: MutationCtx): Promise<UserDoc> {
  const existing = await findUser(ctx);
  if (existing !== null) {
    return existing;
  }

  const identity = await ctx.auth.getUserIdentity();
  if (identity === null) {
    throw new RuleError("unauthenticated", "You must be signed in.");
  }
  checkIssuerConfigured();

  // First authenticated call for this Clerk user: provision a minimal row.
  const now = Date.now();
  const userId = await ctx.db.insert("users", {
    clerkId: identity.subject,
    name: identity.name ?? identity.givenName ?? undefined,
    email: identity.email ?? undefined,
    role: "user",
    trustedLender: false,
    createdAt: now,
    updatedAt: now,
  });

  const created = await ctx.db.get(userId);
  if (created === null) {
    throw new RuleError(
      "user_provision_failed",
      "Could not provision your account.",
    );
  }
  return created;
}

/**
 * Resolve the authenticated user in a read-only context.
 *
 * A *query* cannot write, so a user whose very first action was a query has
 * no row yet. In that case this returns `null` rather than a synthetic
 * placeholder: a fabricated `_id` would look like a real Convex id to the
 * client and would not survive an id validator.
 *
 * Such a user owns nothing, so every read path that needs a real user id
 * treats `null` as "no access".
 */
export async function requireUserForRead(
  ctx: QueryCtx,
): Promise<UserDoc | null> {
  const identity = await ctx.auth.getUserIdentity();
  if (identity === null) {
    throw new RuleError("unauthenticated", "You must be signed in.");
  }
  checkIssuerConfigured();

  return ctx.db
    .query("users")
    .withIndex("by_clerkId", (q) => q.eq("clerkId", identity.subject))
    .unique();
}

/**
 * The placeholder the setup script sets when the Clerk keys are still the
 * ones from the template.
 */
const PLACEHOLDER_ISSUER = "https://replace-me.clerk.accounts.dev";

/**
 * Explain that the Clerk issuer is still the placeholder.
 *
 * Without this, a token signed by nobody in particular is rejected with a
 * bare "Invalid token", which says nothing about what to fix. The check is
 * here rather than in `auth.config.ts` because that file is loaded by every
 * deploy: throwing there would stop the setup before it had finished.
 */
function checkIssuerConfigured(): void {
  if (env.CLERK_JWT_ISSUER_DOMAIN === PLACEHOLDER_ISSUER) {
    throw new RuleError(
      "clerk_not_configured",
      "The Clerk keys are still the placeholders. Add your own keys to " +
        ".env.local and run `npm run setup` again — see the README, step 3.",
    );
  }
}

/** Same as `requireUser` but also enforces the admin role. */
export async function requireAdmin(ctx: MutationCtx): Promise<UserDoc> {
  const user = await requireUser(ctx);
  if (user.role !== "admin") {
    throw new RuleError("forbidden", "This action requires an administrator.");
  }
  return user;
}

/** Read-only admin check. */
export async function requireAdminForRead(ctx: QueryCtx): Promise<UserDoc> {
  const user = await requireUserForRead(ctx);
  if (user === null || user.role !== "admin") {
    throw new RuleError("forbidden", "This action requires an administrator.");
  }
  return user;
}

/**
 * Resolve the authenticated user for a read that must return a *list*.
 *
 * A user who has not been provisioned yet owns nothing, so the list is
 * simply empty rather than an error. This keeps the very first page load
 * (which is a read) from failing for a brand-new account.
 */
export async function requireUserForList(
  ctx: QueryCtx,
): Promise<UserDoc | null> {
  return requireUserForRead(ctx);
}

/** True when the given user is an admin. */
export function isAdmin(user: UserDoc): boolean {
  return user.role === "admin";
}

/**
 * A loan/request is visible to the two parties involved, or to an admin.
 * Used by both queries and mutations to avoid duplicating the check.
 */
export function isPartyOrAdmin(
  user: UserDoc,
  parties: { lenderId: Id<"users">; borrowerId: Id<"users"> },
): boolean {
  if (isAdmin(user)) return true;
  return user._id === parties.lenderId || user._id === parties.borrowerId;
}
