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

export default {
  providers: [
    {
      domain: env.CLERK_JWT_ISSUER_DOMAIN,
      applicationID: "convex",
    },
  ],
} satisfies AuthConfig;
