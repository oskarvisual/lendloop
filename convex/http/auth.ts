import { signRaw, verifySignature, MAX_SIGNATURE_AGE_MS } from "../lib/signing";

/**
 * Shared-secret authentication for n8n -> Convex HTTP calls.
 *
 * Two mechanisms are supported:
 *  1. `x-lendloop-signature` + `x-lendloop-timestamp` — HMAC-SHA256 over the
 *     raw body. Preferred: it protects the payload and provides replay
 *     resistance via the timestamp window.
 *  2. `Authorization: Bearer <secret>` — simple shared secret, kept as a
 *     fallback for curl-based local testing.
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

export type AuthFailure = { ok: false; status: number; error: string };
export type AuthSuccess = { ok: true };

/**
 * Authenticate an incoming HTTP request from n8n.
 *
 * Never throws: it returns a discriminated result so route handlers can
 * respond consistently.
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

  const signatureHeader = request.headers.get("x-lendloop-signature");
  const timestampHeader = request.headers.get("x-lendloop-timestamp");

  if (signatureHeader && timestampHeader) {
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

    const expected = await signRaw(body, secret);
    const provided = signatureHeader.startsWith("sha256=")
      ? signatureHeader.slice("sha256=".length)
      : signatureHeader;

    if (!verifySignature(expected, provided)) {
      return { ok: false, status: 401, error: "Invalid signature." };
    }
    return { ok: true };
  }

  const authorization = request.headers.get("authorization");
  if (authorization?.startsWith("Bearer ")) {
    const token = authorization.slice("Bearer ".length);
    if (safeEqual(token, secret)) {
      return { ok: true };
    }
  }

  return { ok: false, status: 401, error: "Unauthorized." };
}

/** Guard against oversized request bodies. */
export function exceedsMaxBody(body: string): boolean {
  return new TextEncoder().encode(body ?? "").length > MAX_BODY_BYTES;
}
