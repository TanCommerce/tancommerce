import { randomBytes } from "node:crypto";
import { expect, it, vi } from "vite-plus/test";
import { createUcpHandoffToken, verifyUcpHandoffToken } from "../src/ucp-handoff-token.ts";

const binding = { store: "store-a", owner: "shopper-a", origin: "https://shop.example" };

it("binds encrypted handoffs to the store, owner and origin", () => {
  const secret = randomBytes(32);
  const handoff = createUcpHandoffToken(binding, "private-checkout", secret);
  expect(handoff.token).not.toContain("private-checkout");
  expect(verifyUcpHandoffToken(binding, handoff.token, secret)).toEqual({
    checkoutId: "private-checkout",
    expiresAt: handoff.expiresAt,
  });
  for (const changed of [
    { ...binding, owner: "shopper-b" },
    { ...binding, store: "store-b" },
    { ...binding, origin: "https://other.example" },
  ]) {
    expect(verifyUcpHandoffToken(changed, handoff.token, secret)).toBeNull();
  }
  expect(verifyUcpHandoffToken(binding, handoff.token, randomBytes(32))).toBeNull();
  expect(
    verifyUcpHandoffToken(
      binding,
      (handoff.token[0] === "A" ? "B" : "A") + handoff.token.slice(1),
      secret,
    ),
  ).toBeNull();
});

it("expires tokens and rejects insecure configuration", () => {
  vi.useFakeTimers();
  try {
    const secret = randomBytes(32);
    const handoff = createUcpHandoffToken(binding, "checkout", secret);
    vi.setSystemTime(new Date(handoff.expiresAt));
    expect(verifyUcpHandoffToken(binding, handoff.token, secret)).toBeNull();
    expect(() =>
      createUcpHandoffToken({ ...binding, origin: "http://shop.example" }, "checkout", secret),
    ).toThrow();
    expect(() => createUcpHandoffToken(binding, "checkout", new Uint8Array(8))).toThrow();
  } finally {
    vi.useRealTimers();
  }
});
