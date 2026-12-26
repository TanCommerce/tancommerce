import type { CmsOpContext } from "@tanstack/cms-core";
import { getStorage, publicContext } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { paymentSelectionSettingsOps } from "../src/payment-selection-settings.ts";
import {
  confirmShopper,
  op,
  owner,
  providerInitialize,
  setItem,
  staff,
  viewer,
} from "./checkout-fixture.ts";

it("saves private selection settings and exposes only the public policy", async () => {
  expect(await (await op("tancommerceGetCheckoutPaymentSelection")).json()).toEqual({
    result: { requireSelection: false },
  });
  const saved = await op("tancommerceSavePaymentSelectionSettings", {
    token: staff,
    method: "POST",
    input: { requireSelection: true, expectedVersion: "0" },
  });
  expect(saved.status, await saved.clone().text()).toBe(200);
  expect(await saved.json()).toEqual({ result: { requireSelection: true, version: "1" } });
  expect(await (await op("tancommerceGetCheckoutPaymentSelection")).json()).toEqual({
    result: { requireSelection: true },
  });
  const record = await (
    await getStorage()
  ).getDocument("store_settings", "checkout-payment-selection");
  expect(record?.doc).toMatchObject({
    key: "checkout_payment_selection_required",
    valueJson: "yes",
    published: false,
  });
  const stale = await op("tancommerceSavePaymentSelectionSettings", {
    token: staff,
    method: "POST",
    input: { requireSelection: false, expectedVersion: "0" },
  });
  expect(stale.status).toBe(409);
  const implicit = await op("tancommerceStartCheckout", {
    token: owner,
    method: "POST",
    input: { checkoutId: "checkout-" + "a".repeat(64) },
  });
  expect(implicit.status).toBe(400);
  expect(await implicit.json()).toMatchObject({
    error: { message: "Select an available payment method." },
  });
});

it("rejects unprivileged, scoped and invalid settings writes", async () => {
  for (const token of [undefined, viewer]) {
    const result = await op("tancommerceSavePaymentSelectionSettings", {
      token,
      method: "POST",
      input: { requireSelection: true, expectedVersion: "0" },
    });
    expect(result.status).toBe(403);
  }
  const invalid = await op("tancommerceSavePaymentSelectionSettings", {
    token: staff,
    method: "POST",
    input: { requireSelection: "yes", expectedVersion: "0" },
  });
  expect(invalid.status).toBeGreaterThanOrEqual(400);
  const [, read] = paymentSelectionSettingsOps();
  const context: CmsOpContext = {
    actor: "agent",
    request: new Request("https://store.example.test"),
    access: publicContext(),
    session: {
      isAuthenticated: true,
      isAdmin: true,
      role: "admin",
      user: { id: "staff" },
      permissions: ["content.read"],
      agent: "agent",
    },
  };
  await expect(read.run({}, context)).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(
    await (await getStorage()).getDocument("store_settings", "checkout-payment-selection"),
  ).toBeNull();
});

it("requires an eligible provider selection before initializing payment", async () => {
  const saved = await op("tancommerceSavePaymentSelectionSettings", {
    token: staff,
    method: "POST",
    input: { requireSelection: true, expectedVersion: "0" },
  });
  expect(saved.status).toBe(200);
  await setItem(owner, "sand", 1);
  const checkout = await confirmShopper(owner);
  const input = { checkoutId: checkout.id, customerEmail: "buyer@example.com" };
  for (const providerId of [undefined, "other"]) {
    const response = await op("tancommerceStartProviderCheckout", {
      token: owner,
      method: "POST",
      input: { ...input, providerId },
    });
    expect(response.status).toBe(400);
  }
  expect(providerInitialize).not.toHaveBeenCalled();
  const selected = await op("tancommerceStartProviderCheckout", {
    token: owner,
    method: "POST",
    input: { ...input, providerId: "fixture" },
  });
  expect(selected.status, await selected.clone().text()).toBe(200);
  expect(providerInitialize).toHaveBeenCalledOnce();
}, 20_000);
