import { describe, expect, it } from "vitest";
import {
  canonicalize,
  sign,
  signRaw,
  verifySignature,
  assertFreshTimestamp,
  buildEventId,
  MAX_SIGNATURE_AGE_MS,
} from "../convex/lib/signing";

const SECRET = "test-signing-secret";

describe("canonicalize", () => {
  it("sorts object keys", () => {
    expect(canonicalize({ b: 1, a: 2 })).toBe('{"a":2,"b":1}');
  });

  it("produces the same output regardless of key insertion order", () => {
    const first = canonicalize({ type: "x", id: 1, extra: true });
    const second = canonicalize({ extra: true, id: 1, type: "x" });
    expect(first).toBe(second);
  });

  it("handles nested objects", () => {
    expect(canonicalize({ z: { b: 1, a: 2 }, a: 3 })).toBe(
      '{"a":3,"z":{"a":2,"b":1}}',
    );
  });

  it("handles arrays without sorting their contents", () => {
    expect(canonicalize([3, 1, 2])).toBe("[3,1,2]");
  });

  it("encodes null and primitives", () => {
    expect(canonicalize(null)).toBe("null");
    expect(canonicalize("x")).toBe('"x"');
    expect(canonicalize(42)).toBe("42");
    expect(canonicalize(true)).toBe("true");
  });
});

describe("sign / signRaw", () => {
  it("produces a hex sha256 digest", async () => {
    const signature = await sign({ a: 1 }, SECRET);
    expect(signature).toMatch(/^[0-9a-f]{64}$/);
  });

  it("is deterministic for the same payload", async () => {
    expect(await sign({ a: 1, b: 2 }, SECRET)).toBe(
      await sign({ b: 2, a: 1 }, SECRET),
    );
  });

  it("differs for a different secret", async () => {
    expect(await sign({ a: 1 }, SECRET)).not.toBe(
      await sign({ a: 1 }, "other-secret"),
    );
  });

  it("differs for a different payload", async () => {
    expect(await sign({ a: 1 }, SECRET)).not.toBe(
      await sign({ a: 2 }, SECRET),
    );
  });

  it("signRaw hashes the exact bytes it is given", async () => {
    // A trailing newline changes the digest: this is why the Convex side
    // signs the same string it puts on the wire.
    const withNewline = await signRaw('{"a":1}\n', SECRET);
    const withoutNewline = await signRaw('{"a":1}', SECRET);
    expect(withNewline).not.toBe(withoutNewline);
  });
});

describe("verifySignature", () => {
  it("accepts a matching signature", async () => {
    const payload = { eventId: "e1", type: "request.created" };
    const signature = await sign(payload, SECRET);
    expect(verifySignature(signature, signature)).toBe(true);
  });

  it("rejects a mismatched signature", async () => {
    const signature = await sign({ a: 1 }, SECRET);
    expect(verifySignature(signature, "0".repeat(64))).toBe(false);
  });

  it("rejects a signature of the wrong length", async () => {
    const signature = await sign({ a: 1 }, SECRET);
    expect(verifySignature(signature, signature.slice(0, 10))).toBe(false);
  });

  it("rejects a missing signature", async () => {
    const signature = await sign({ a: 1 }, SECRET);
    expect(verifySignature(signature, null)).toBe(false);
    expect(verifySignature(signature, undefined)).toBe(false);
  });

  it("rejects a signature computed with a different secret", async () => {
    const signature = await sign({ a: 1 }, "attacker-secret");
    expect(verifySignature(await sign({ a: 1 }, SECRET), signature)).toBe(false);
  });
});

describe("assertFreshTimestamp", () => {
  const now = 1_700_000_000_000;

  it("accepts a timestamp inside the window", () => {
    expect(() => assertFreshTimestamp(now - 1_000, now)).not.toThrow();
  });

  it("accepts a timestamp at the exact boundary", () => {
    expect(() =>
      assertFreshTimestamp(now - MAX_SIGNATURE_AGE_MS, now),
    ).not.toThrow();
  });

  it("rejects a timestamp older than the window", () => {
    expect(() =>
      assertFreshTimestamp(now - MAX_SIGNATURE_AGE_MS - 1, now),
    ).toThrow(/too old/i);
  });

  it("rejects a timestamp far in the future", () => {
    expect(() => assertFreshTimestamp(now + 120_000, now)).toThrow(/future/i);
  });

  it("rejects a non-numeric timestamp", () => {
    expect(() => assertFreshTimestamp(Number.NaN, now)).toThrow(/invalid/i);
  });
});

describe("buildEventId", () => {
  it("joins the non-empty parts", () => {
    expect(buildEventId("request.created", "r1", "l1", "u1")).toBe(
      "request.created:r1:l1:u1",
    );
  });

  it("skips empty parts", () => {
    expect(buildEventId("request.created", "", undefined as never, "u1")).toBe(
      "request.created:u1",
    );
  });
});
