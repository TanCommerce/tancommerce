import { randomUUID } from "node:crypto";
import { listAs } from "@tanstack/cms-core/server";
import { expect, it, vi } from "vite-plus/test";
import {
  confirm,
  getQuoteVersion,
  op,
  owner,
  setItem,
  staff,
  context,
} from "./checkout-fixture.ts";

it("applies the private merchant hold duration when the shopper confirms the quote", async () => {
  const saved = await op("tancommerceSaveStockHoldSettings", {
    token: staff,
    method: "POST",
    input: { holdStockMinutes: 12, expectedRevision: 0 },
  });
  expect(saved.status).toBe(200);
  expect((await setItem(owner, "sand", 1)).status).toBe(200);
  const version = await getQuoteVersion(owner);
  const now = Date.parse("2026-12-20T12:00:00.000Z");
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  try {
    const response = await confirm(owner, version, randomUUID());
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      result: { expiresAt: new Date(now + 12 * 60_000).toISOString() },
    });
  } finally {
    clock.mockRestore();
  }
});

it("rejects shopper-supplied hold durations", async () => {
  expect((await setItem(owner, "sand", 1)).status).toBe(200);
  const version = await getQuoteVersion(owner);
  const response = await op("tancommerceConfirmCheckout", {
    token: owner,
    method: "POST",
    input: {
      quoteVersion: version,
      requestId: randomUUID(),
      holdStockMinutes: 1,
    },
  });
  expect(response.status).toBeGreaterThanOrEqual(400);
  expect((await listAs(context, { collection: "checkout_attempt" })).items).toHaveLength(0);
});
