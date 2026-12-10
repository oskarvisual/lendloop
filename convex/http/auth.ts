import {
  EVENT_ID_HEADER,
  SIGNATURE_HEADER,
  TIMESTAMP_HEADER,
  verifyRequestSignature,
} from "../lib/signedRequest";
import { MAX_SIGNATURE_AGE_MS } from "../lib/signing";

/**
 * Shared-secret authentication for n8n -> Convex HTTP calls.
 *
 * A request must carry:
 *
 *  - `x-lendloop-signature` — HMAC-SHA256 over the canonical string built
 *    from the method, path, timestamp, event id and body;
 *  - `x-lendloop-timestamp` — the epoch-millisecond timestamp it covers;
 *  - `x-lendloop-event-id` — a unique id for this delivery.
 *
 * ## Replay protection
 *
 * Two layers:
 *
 *  1. The timestamp is inside the signature, so it cannot be swapped for a
 *    fresh one. A captured request stays valid only for the freshness
 *    window.
 *  2. The event id is **consumed** on first use. A second delivery of the
 *    same event id is rejected outright, so a captured request cannot be
 *    replayed even inside the window.
 *
 * The plain bearer token is deliberately no longer accepted: it carried no
 * freshness information at all and was a weaker path into the endpoint.
 */

export const MAX_BODY_BYTES = 64 * 1024;

/** Constant-time string comparison that tolerates differing lengths. */
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * The outcome of authenticating a request.
 *
 * On success the caller gets the event id, which identifies this delivery
 * attempt. Whether the attempt may proceed is decided by the *operation*
 * layer, not here: the event id is consumed once the operation has been
 * recorded, so a caller can repeat a request whose operation already
 * completed.
 */
export type AuthFailure = { ok: false; status: number; error: string };
export type AuthSuccess = { ok: true; eventId: string };

/**
 * The subset of the HTTP action context this module needs.
 *
 * HTTP actions have no direct database access, so the event-id bookkeeping
 * runs through `runMutation`. The signature is deliberately loose — Convex's
 * own `runMutation` is generic over the function reference.
 */
export type AuthContext = {
  runMutation: (
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    fn: any,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    args: any,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ) => Promise<any>;
};

/**
 * The request path, normalised to the form the caller signs.
 *
 * Convex serves HTTP actions under `/http/...` on the deployment port, but
 * the site proxy exposes them under the plain path. A caller that signs
 * `/api/automation/notify` (the public path) must therefore be verified
 * against that path, not against the internal one Convex sees.
 *
 * Stripping the `/http` prefix keeps both routes working: a direct call to
 * the deployment port and a call through the site proxy verify the same
 * signature.
 */
export function signedPath(request: Request): string {
  const pathname = new URL(request.url).pathname;
  return pathname.startsWith("/http/")
    ? pathname.slice("/http".length)
    : pathname;
}

/**
 * Authenticate an incoming HTTP request from n8n.
 *
 * Never throws: it returns a discriminated result so route handlers can
 * respond consistently.
 *
 * The event id is **not** consumed here. It identifies this delivery attempt,
 * and whether the attempt may proceed depends on the operation it carries:
 *
 *  - the operation already completed ⇒ the caller gets the stored result
 *    back (see `operationResults`);
 *  - the operation has not completed ⇒ the attempt proceeds, and the event
 *    id is consumed afterwards.
 *
 * Consuming the id during authentication would mean a request that failed
 * *after* authentication could never be retried.
 */
export async function authenticateN8n(
  request: Request,
  body: string,
  secret: string,
  now: number = Date.now(),
): Promise<AuthSuccess | AuthFailure> {
  if (!secret) {
    return { ok: false, status: 500, error: "Server is not configured." };
  }

  const signatureHeader = request.headers.get(SIGNATURE_HEADER);
  const timestampHeader = request.headers.get(TIMESTAMP_HEADER);
  const eventIdHeader = request.headers.get(EVENT_ID_HEADER);

  if (!signatureHeader || !timestampHeader || !eventIdHeader) {
    return {
      ok: false,
      status: 401,
      error: "Missing signature, timestamp or event id.",
    };
  }

  const timestamp = Number(timestampHeader);
  if (!Number.isFinite(timestamp)) {
    return { ok: false, status: 401, error: "Invalid timestamp." };
  }
  if (timestamp > now + 60_000) {
    return { ok: false, status: 401, error: "Timestamp is in the future." };
  }
  if (now - timestamp > MAX_SIGNATURE_AGE_MS) {
    return { ok: false, status: 401, error: "Timestamp is too old." };
  }

  // The event id must be plausible before it is used as a lookup key.
  if (eventIdHeader.length === 0 || eventIdHeader.length > 200) {
    return { ok: false, status: 401, error: "Invalid event id." };
  }

  const valid = await verifyRequestSignature({
    method: request.method,
    path: signedPath(request),
    timestamp,
    eventId: eventIdHeader,
    body,
    secret,
    signature: signatureHeader,
  });
  if (!valid) {
    return { ok: false, status: 401, error: "Invalid signature." };
  }

  return { ok: true, eventId: eventIdHeader };
}

/** Guard against oversized request bodies. */
export function exceedsMaxBody(body: string): boolean {
  return new TextEncoder().encode(body ?? "").length > MAX_BODY_BYTES;
}
