import { defineApp } from "convex/server";
import { v } from "convex/values";

/**
 * Declared environment variables. Declaring them makes deploys fail early
 * when a secret is missing, and gives typed access via `env.*`.
 */
export default defineApp({
  env: {
    CLERK_JWT_ISSUER_DOMAIN: v.string(),
    /** Shared secret used to authenticate n8n -> Convex calls. */
    N8N_SHARED_SECRET: v.string(),
    /** HMAC key used to sign Convex -> n8n payloads. */
    AUTOMATION_SIGNING_SECRET: v.string(),
    /**
     * URL n8n exposes for receiving Convex events.
     * Optional: when it is absent, event delivery is a no-op and only the
     * absence of a webhook is recorded.
     */
    AUTOMATION_WEBHOOK_URL: v.optional(v.string()),
    /**
     * Guards the local development seeding helpers. Never set in production.
     */
    ALLOW_DEV_SEEDING: v.optional(v.string()),
    /**
     * IANA timezone used to interpret loan calendar days, e.g. `Europe/Madrid`.
     *
     * A request's "from" and "until" are calendar days. Storing them as UTC
     * midnight would make a loan due today look overdue from midnight, so
     * the last day is stored as the end of that day in this timezone.
     *
     * The UI must render dates in the same timezone.
     */
    LOAN_TIMEZONE: v.optional(v.string()),
  },
});
