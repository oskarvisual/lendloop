/**
 * HMAC-SHA256 signing helpers built on the Web Crypto API.
 *
 * The Convex default runtime exposes `crypto.subtle`, so these helpers work
 * without opting into the Node.js runtime (which cannot be mixed with
 * queries/mutations in the same file).
 */

/**
 * Canonical JSON serialisation with **sorted object keys**.
 *
 * Both Convex and n8n must produce byte-identical payloads for the signature
 * to match, so key ordering has to be deterministic on both sides.
 */
export function canonicalize(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value ?? null);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalize).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  const parts = keys.map((k) => `${JSON.stringify(k)}:${canonicalize(obj[k])}`);
  return `{${parts.join(",")}}`;
}

const encoder = new TextEncoder();

/** Compute the HMAC SHA-256 signature (hex) of a canonical payload. */
export async function sign(payload: unknown, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(canonicalize(payload)),
  );
  return bytesToHex(new Uint8Array(signature));
}

/** Sign a raw string body (used for the n8n -> Convex direction). */
export async function signRaw(body: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(body));
  return bytesToHex(new Uint8Array(signature));
}

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) {
    out += byte.toString(16).padStart(2, "0");
  }
  return out;
}

/**
 * Constant-time comparison of two hex signatures.
 *
 * The length check short-circuits first (it leaks only the length, which is
 * public), and the byte comparison itself runs in constant time.
 */
export function verifySignature(
  expected: string,
  provided: string | null | undefined,
): boolean {
  if (!provided) return false;
  const a = encoder.encode(expected);
  const b = encoder.encode(provided);
  if (a.length !== b.length) return false;

  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

/** Maximum age (ms) allowed on a signed request before it is rejected. */
export const MAX_SIGNATURE_AGE_MS = 5 * 60 * 1000;

/**
 * How long a completed operation's result is kept for idempotency.
 *
 * This is deliberately **not** the signature window. The two answer different
 * questions:
 *
 *  - the signature window answers "is this request fresh?", and a short
 *    window is right: it bounds how long a captured request can be replayed.
 *  - the idempotency window answers "has this operation already run?", and
 *    it has to cover the whole period in which the operation *can* repeat.
 *
 * The daily reminder workflow re-runs once a day and sends the same event id
 * for the same loan and the same calendar day. If the result were pruned
 * after the signature window, the next run would notify the borrower again
 * for a reminder they already received. So the result has to outlive the
 * window in which the operation repeats.
 *
 * A day covers the reminder workflow's repeat. The request-notification
 * operations are keyed per request and never repeat, but keeping them for the
 * same period costs nothing and keeps one rule for the whole table.
 */
export const OPERATION_IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Reject requests whose timestamp is missing, malformed, in the future, or
 * older than the allowed window. This limits replay of a captured payload.
 */
export function assertFreshTimestamp(
  timestamp: number,
  now: number = Date.now(),
  maxAgeMs: number = MAX_SIGNATURE_AGE_MS,
): void {
  if (!Number.isFinite(timestamp)) {
    throw new Error("Missing or invalid timestamp.");
  }
  if (timestamp > now + 60_000) {
    throw new Error("Timestamp is in the future.");
  }
  if (now - timestamp > maxAgeMs) {
    throw new Error("Timestamp is too old.");
  }
}

/** Stable identifier for an automation event. */
export function buildEventId(...parts: string[]): string {
  return parts.filter(Boolean).join(":");
}
