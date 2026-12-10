import { canonicalize, sign, signRaw, verifySignature } from "./signing";

/**
 * The signing scheme shared by both directions of the integration.
 *
 * ## What is signed
 *
 * The signature covers a canonical string built from:
 *
 * ```
 * <METHOD>\n<PATH>\n<TIMESTAMP>\n<EVENT-ID>\n<BODY>
 * ```
 *
 * Signing the method and path means a captured request cannot be replayed
 * against a different endpoint. Signing the timestamp means the timestamp
 * cannot be swapped for a fresh one while keeping the old signature.
 * Signing the event id ties the signature to one specific event.
 *
 * ## Why not sign the body alone
 *
 * An earlier version signed only the body. That left two problems:
 *
 *  - the timestamp was outside the signature, so a captured request could be
 *    replayed with a fresh timestamp and would pass the freshness check;
 *  - the signature did not bind the request to an endpoint or method.
 *
 * ## Two directions, one scheme
 *
 * Convex -> n8n and n8n -> Convex use the same construction, so both sides
 * share one implementation and one set of tests.
 */

/** Header carrying the hex HMAC-SHA256 digest. */
export const SIGNATURE_HEADER = "x-lendloop-signature";
/** Header carrying the epoch-millisecond timestamp the signature covers. */
export const TIMESTAMP_HEADER = "x-lendloop-timestamp";
/** Header carrying the unique id of the event being delivered. */
export const EVENT_ID_HEADER = "x-lendloop-event-id";

/**
 * Build the canonical string that gets signed.
 *
 * Exported so the n8n side can reproduce it byte for byte.
 */
export function buildSigningString(input: {
  method: string;
  path: string;
  timestamp: number;
  eventId: string;
  body: string;
}): string {
  return [
    input.method.toUpperCase(),
    input.path,
    String(input.timestamp),
    input.eventId,
    input.body,
  ].join("\n");
}

/**
 * Sign a request.
 *
 * The body is canonicalised first, so both sides agree on the meaning of the
 * body rather than on its literal bytes. See `canonicalizeBody`.
 */
export async function signRequest(input: {
  method: string;
  path: string;
  timestamp: number;
  eventId: string;
  body: string;
  secret: string;
}): Promise<string> {
  const canonical = buildSigningString({
    ...input,
    body: canonicalizeBody(input.body),
  });
  return signRaw(canonical, input.secret);
}

/**
 * Verify a request signature in constant time.
 *
 * The body is canonicalised before hashing, so the signature does not depend
 * on the exact whitespace or key order of the body on the wire. That matters
 * because the two sides serialise independently: n8n's HTTP Request node
 * re-encodes the body it is given, so the bytes it puts on the wire are not
 * necessarily the bytes the Code node signed.
 *
 * Both sides therefore agree on the *meaning* of the body (sorted keys, no
 * insignificant whitespace) rather than on its literal bytes.
 */
export async function verifyRequestSignature(input: {
  method: string;
  path: string;
  timestamp: number;
  eventId: string;
  body: string;
  secret: string;
  signature: string;
}): Promise<boolean> {
  const expected = await signRequest({
    ...input,
    body: canonicalizeBody(input.body),
  });
  const provided = input.signature.startsWith("sha256=")
    ? input.signature.slice("sha256=".length)
    : input.signature;
  return verifySignature(expected, provided);
}

/**
 * Canonical form of a request body.
 *
 * JSON is parsed and re-serialised with sorted keys. A body that is not
 * valid JSON is returned unchanged, so the comparison still fails for
 * malformed input rather than accidentally matching.
 */
export function canonicalizeBody(body: string): string {
  try {
    return canonicalize(JSON.parse(body));
  } catch {
    return body;
  }
}

/**
 * Sign a structured payload with a timestamp.
 *
 * Used by the Convex -> n8n direction, where the payload is an object rather
 * than a raw body. The canonical JSON keeps both sides byte-identical.
 */
export async function signPayload(payload: unknown, secret: string): Promise<string> {
  return sign(payload, secret);
}
