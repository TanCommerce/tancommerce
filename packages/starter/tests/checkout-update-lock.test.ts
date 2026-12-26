import { describe, expect, it } from "vite-plus/test";
import { createCheckoutUpdateLock } from "../src/checkout-update-lock.ts";

describe("checkout update lock", () => {
  it("rejects overlapping mutations and confirmation until the quote refresh finishes", () => {
    const lock = createCheckoutUpdateLock();
    expect(lock.tryAcquire()).toBe(true);
    expect(lock.tryAcquire()).toBe(false);
    expect(lock.tryAcquire()).toBe(false);
    lock.release();
    expect(lock.tryAcquire()).toBe(true);
  });

  it("keeps separate checkout sessions independent", () => {
    const first = createCheckoutUpdateLock();
    const second = createCheckoutUpdateLock();
    expect(first.tryAcquire()).toBe(true);
    expect(second.tryAcquire()).toBe(true);
  });
});
