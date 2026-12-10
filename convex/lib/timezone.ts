import { env } from "../_generated/server";
import { DEFAULT_LOAN_TIMEZONE } from "./dates";

/**
 * The timezone loan calendar days are interpreted in.
 *
 * Configured on the Convex deployment as `LOAN_TIMEZONE` (an IANA name such as
 * `Europe/Madrid`). It falls back to UTC when unset, so a fresh deployment
 * still behaves correctly — it just uses UTC days.
 *
 * The UI reads the same value so "due 12 May" and the overdue rule agree.
 */
export function loanTimezone(): string {
  return env.LOAN_TIMEZONE ?? DEFAULT_LOAN_TIMEZONE;
}
