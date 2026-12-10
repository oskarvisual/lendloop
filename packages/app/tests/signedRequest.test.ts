import { describe, expect, it } from "vitest";
import {
  buildSigningString,
  signRequest,
  verifyRequestSignature,
} from "../convex/lib/signedRequest";
import { MAX_SIGNATURE_AGE_MS } from "../convex/lib/signing";

const SECRET = "request-signing-secret";

const base = {
  method: "POST",
  path: "/api/automation/activity",
  timestamp: 1_700_000_000_000,
  eventId: "request.created:abc:user1",
  body: '{"type":"request.created"}',
};

describe("buildSigningString", () => {
  it("joins the parts with newlines", () => {
    expect(buildSigningString(base)).toBe(
      "POST\n/api/automation/activity\n1700000000000\nrequest.created:abc:user1\n{\"type\":\"request.created\"}",
    );
  });

  it("includes the method", () => {
    expect(buildSigningString(base)).toContain("POST");
    expect(buildSigningString({ ...base, method: "GET" })).toContain("GET");
  });

  it("includes the path", () => {
    expect(buildSigningString(base)).toContain("/api/automation/activity");
  });

  it("includes the timestamp", () => {
    expect(buildSigningString(base)).toContain("1700000000000");
  });

  it("includes the event id", () => {
    expect(buildSigningString(base)).toContain("request.created:abc:user1");
  });
});

describe("signRequest / verifyRequestSignature", () => {
  it("accepts a matching signature", async () => {
    const signature = await signRequest({ ...base, secret: SECRET });
    expect(
      await verifyRequestSignature({ ...base, secret: SECRET, signature }),
    ).toBe(true);
  });

  it("accepts a signature with the sha256= prefix", async () => {
    const signature = await signRequest({ ...base, secret: SECRET });
    expect(
      await verifyRequestSignature({
        ...base,
        secret: SECRET,
        signature: `sha256=${signature}`,
      }),
    ).toBe(true);
  });

  it("rejects a signature made with a different secret", async () => {
    const signature = await signRequest({ ...base, secret: "other" });
    expect(
      await verifyRequestSignature({ ...base, secret: SECRET, signature }),
    ).toBe(false);
  });

  it("rejects a tampered body", async () => {
    const signature = await signRequest({ ...base, secret: SECRET });
    expect(
      await verifyRequestSignature({
        ...base,
        body: '{"type":"request.approved"}',
        secret: SECRET,
        signature,
      }),
    ).toBe(false);
  });

  it("rejects a swapped timestamp", async () => {
    // The timestamp is inside the signature, so it cannot be refreshed
    // without invalidating the digest.
    const signature = await signRequest({ ...base, secret: SECRET });
    expect(
      await verifyRequestSignature({
        ...base,
        timestamp: base.timestamp + 1_000,
        secret: SECRET,
        signature,
      }),
    ).toBe(false);
  });

  it("rejects a swapped event id", async () => {
    const signature = await signRequest({ ...base, secret: SECRET });
    expect(
      await verifyRequestSignature({
        ...base,
        eventId: "request.created:other:user1",
        secret: SECRET,
        signature,
      }),
    ).toBe(false);
  });

  it("rejects a swapped method", async () => {
    const signature = await signRequest({ ...base, secret: SECRET });
    expect(
      await verifyRequestSignature({
        ...base,
        method: "GET",
        secret: SECRET,
        signature,
      }),
    ).toBe(false);
  });

  it("rejects a swapped path", async () => {
    // A captured signature cannot be replayed against another endpoint.
    const signature = await signRequest({ ...base, secret: SECRET });
    expect(
      await verifyRequestSignature({
        ...base,
        path: "/api/automation/notify",
        secret: SECRET,
        signature,
      }),
    ).toBe(false);
  });

  it("is deterministic", async () => {
    expect(await signRequest({ ...base, secret: SECRET })).toBe(
      await signRequest({ ...base, secret: SECRET }),
    );
  });

  it("does not depend on the key order of the body", async () => {
    // The two sides serialise independently, so the signature has to cover
    // the meaning of the body rather than its literal bytes.
    const a = '{"type":"request.created","status":"success"}';
    const b = '{"status":"success","type":"request.created"}';

    const signature = await signRequest({ ...base, body: a, secret: SECRET });
    expect(
      await verifyRequestSignature({
        ...base,
        body: b,
        secret: SECRET,
        signature,
      }),
    ).toBe(true);
  });

  it("does not depend on insignificant whitespace", async () => {
    const a = '{"type":"request.created"}';
    const b = '{\n  "type": "request.created"\n}';

    const signature = await signRequest({ ...base, body: a, secret: SECRET });
    expect(
      await verifyRequestSignature({
        ...base,
        body: b,
        secret: SECRET,
        signature,
      }),
    ).toBe(true);
  });

  it("still rejects a body whose meaning changed", async () => {
    const signature = await signRequest({
      ...base,
      body: '{"type":"request.created"}',
      secret: SECRET,
    });
    expect(
      await verifyRequestSignature({
        ...base,
        body: '{"type":"request.declined"}',
        secret: SECRET,
        signature,
      }),
    ).toBe(false);
  });
});

describe("the freshness window", () => {
  it("is five minutes", () => {
    expect(MAX_SIGNATURE_AGE_MS).toBe(5 * 60 * 1000);
  });
});
