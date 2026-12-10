import type { AuthConfig } from "convex/server";
import { env } from "./_generated/server";

/**
 * Clerk is the identity provider for this deployment.
 *
 * `domain` is the Clerk Frontend API URL. It is the JWT issuer, so it must
 * match the instance that actually signed the token.
 *
 * `applicationID` must match the audience of the token. The modern Clerk
 * session token carries `aud: "convex"` once the Convex integration is
 * activated in the Clerk dashboard. If your instance still uses the legacy
 * JWT template (a template literally named `convex`), set
 * `template: "convex"` here as well.
 */

/**
 * The placeholder the setup script sets when the Clerk keys are still the
 * ones from the template.
 */
const PLACEHOLDER_ISSUER = "https://replace-me.clerk.accounts.dev";

if (env.CLERK_JWT_ISSUER_DOMAIN === PLACEHOLDER_ISSUER) {
  throw new Error(
    "The Clerk issuer is still the placeholder. Add your Clerk keys to " +
      ".env.local and run `npm run setup` again — see the README, step 3.",
  );
}

export default {
  providers: [
    {
      domain: env.CLERK_JWT_ISSUER_DOMAIN,
      applicationID: "convex",
    },
  ],
} satisfies AuthConfig;
