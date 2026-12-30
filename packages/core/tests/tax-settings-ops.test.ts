import type { CmsOpContext } from "@tanstack/cms-core";
import { commitDocument, getStorage, publicContext } from "@tanstack/cms-core/server";
import { expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import { storeSettingsCollection } from "../src/collections/index.ts";
import { loadStoreCheckoutTaxPolicy } from "../src/store-checkout-tax-policy.server.ts";
import { op, staff, viewer } from "./checkout-fixture.ts";
import { taxSettingsOps } from "../src/tax-settings-ops.ts";

const taxSettingsResultSchema = z.object({
  enabled: z.boolean(),
  calculationBasedOn: z.enum(["shipping", "billing", "base"]),
  shopTaxAddress: z
    .object({
      country: z.string(),
      region: z.string().optional(),
      postcode: z.string().optional(),
      city: z.string().optional(),
    })
    .nullable(),
  priceBasis: z.enum(["exclusive", "inclusive"]),
  rounding: z.enum(["line", "subtotal"]),
  taxDisplayShop: z.enum(["inclusive", "exclusive"]),
  taxDisplayCart: z.enum(["inclusive", "exclusive"]),
  taxTotalDisplay: z.enum(["single", "itemized"]),
  priceDisplaySuffix: z.string(),
  version: z.string(),
  checkoutReady: z.boolean(),
});

it("reads and atomically saves private store tax settings with an aggregate revision", async () => {
  const initialResponse = await op("tancommerceGetTaxSettings", { token: staff });
  expect(initialResponse.status).toBe(200);
  const initial = z
    .object({ result: taxSettingsResultSchema })
    .parse(await initialResponse.json()).result;
  expect(initial).toEqual({
    enabled: true,
    calculationBasedOn: "shipping",
    shopTaxAddress: null,
    priceBasis: "exclusive",
    rounding: "line",
    taxDisplayShop: "exclusive",
    taxDisplayCart: "exclusive",
    taxTotalDisplay: "itemized",
    priceDisplaySuffix: "",
    version: expect.any(String),
    checkoutReady: true,
  });

  const saveResponse = await op("tancommerceSaveTaxSettings", {
    token: staff,
    method: "POST",
    input: {
      calculationBasedOn: "base",
      shopTaxAddress: {
        country: "us",
        region: "CA",
        postcode: "94103",
        city: "San Francisco",
      },
      priceBasis: "inclusive",
      rounding: "subtotal",
      taxDisplayShop: "inclusive",
      taxDisplayCart: "exclusive",
      taxTotalDisplay: "single",
      priceDisplaySuffix: " tax included",
      expectedVersion: initial.version,
    },
  });
  expect(saveResponse.status, await saveResponse.clone().text()).toBe(200);
  expect(await saveResponse.json()).toEqual({
    result: {
      enabled: true,
      calculationBasedOn: "base",
      shopTaxAddress: {
        country: "US",
        region: "CA",
        postcode: "94103",
        city: "San Francisco",
      },
      priceBasis: "inclusive",
      rounding: "subtotal",
      taxDisplayShop: "inclusive",
      taxDisplayCart: "exclusive",
      taxTotalDisplay: "single",
      priceDisplaySuffix: " tax included",
      version: expect.any(String),
      checkoutReady: true,
    },
  });

  const storage = await getStorage();
  expect(await storage.getDocument(storeSettingsCollection.name, "tax-enabled")).toBeNull();
  const savedAddress = await storage.getDocument(storeSettingsCollection.name, "shop-tax-address");
  expect(savedAddress?.doc).toMatchObject({
    key: "shop_tax_address",
    valueJson: JSON.stringify({
      country: "US",
      region: "CA",
      postcode: "94103",
      city: "San Francisco",
    }),
    published: false,
  });
  await expect(loadStoreCheckoutTaxPolicy(storage)).resolves.toMatchObject({
    calculationBasedOn: "base",
    priceBasis: "inclusive",
    rounding: "subtotal",
    taxDisplayShop: "inclusive",
    taxDisplayCart: "exclusive",
    taxTotalDisplay: "single",
  });
});

it("lets staff repair an incomplete base-address setting and rejects stale writes", async () => {
  const storage = await getStorage();
  await commitDocument(storeSettingsCollection.name, "tax-calculation-based-on", {
    key: "tax_calculation_based_on",
    valueJson: "base",
    published: false,
  });

  const initialResponse = await op("tancommerceGetTaxSettings", { token: staff });
  const initial = z
    .object({ result: taxSettingsResultSchema })
    .parse(await initialResponse.json()).result;
  expect(initial).toMatchObject({
    calculationBasedOn: "base",
    shopTaxAddress: null,
    checkoutReady: false,
  });

  const missingAddress = await op("tancommerceSaveTaxSettings", {
    token: staff,
    method: "POST",
    input: {
      calculationBasedOn: "base",
      shopTaxAddress: null,
      priceBasis: "exclusive",
      rounding: "line",
      taxDisplayShop: "exclusive",
      taxDisplayCart: "exclusive",
      taxTotalDisplay: "itemized",
      priceDisplaySuffix: "",
      expectedVersion: initial.version,
    },
  });
  expect(missingAddress.status).toBe(409);
  expect(await storage.getDocument(storeSettingsCollection.name, "shop-tax-address")).toBeNull();

  const repaired = await op("tancommerceSaveTaxSettings", {
    token: staff,
    method: "POST",
    input: {
      calculationBasedOn: "base",
      shopTaxAddress: { country: "GB" },
      priceBasis: "exclusive",
      rounding: "line",
      taxDisplayShop: "exclusive",
      taxDisplayCart: "exclusive",
      taxTotalDisplay: "itemized",
      priceDisplaySuffix: "",
      expectedVersion: initial.version,
    },
  });
  expect(repaired.status, await repaired.clone().text()).toBe(200);
  const repairedResult = z
    .object({ result: taxSettingsResultSchema })
    .parse(await repaired.json()).result;
  expect(repairedResult).toMatchObject({
    calculationBasedOn: "base",
    shopTaxAddress: { country: "GB" },
    checkoutReady: true,
  });

  const stale = await op("tancommerceSaveTaxSettings", {
    token: staff,
    method: "POST",
    input: {
      calculationBasedOn: "shipping",
      shopTaxAddress: null,
      priceBasis: "exclusive",
      rounding: "line",
      taxDisplayShop: "exclusive",
      taxDisplayCart: "exclusive",
      taxTotalDisplay: "itemized",
      priceDisplaySuffix: "",
      expectedVersion: initial.version,
    },
  });
  expect(stale.status).toBe(409);
  expect(await stale.json()).toMatchObject({
    error: { message: expect.stringContaining("changed") },
  });
  await expect(loadStoreCheckoutTaxPolicy(storage)).resolves.toMatchObject({
    calculationBasedOn: "base",
    shopTaxAddress: { country: "GB" },
  });
});

it("denies unauthenticated and non-staff tax setting operations", async () => {
  expect((await op("tancommerceGetTaxSettings")).status).toBe(403);
  expect(
    (
      await op("tancommerceSaveTaxSettings", {
        method: "POST",
        input: {
          calculationBasedOn: "shipping",
          shopTaxAddress: null,
          priceBasis: "exclusive",
          rounding: "line",
          taxDisplayShop: "exclusive",
          taxDisplayCart: "exclusive",
          taxTotalDisplay: "itemized",
          priceDisplaySuffix: "",
          expectedVersion: "[]",
        },
      })
    ).status,
  ).toBe(403);
  expect((await op("tancommerceGetTaxSettings", { token: viewer })).status).toBe(403);
  expect(
    (
      await op("tancommerceSaveTaxSettings", {
        token: viewer,
        method: "POST",
        input: {
          calculationBasedOn: "shipping",
          shopTaxAddress: null,
          priceBasis: "exclusive",
          rounding: "line",
          taxDisplayShop: "exclusive",
          taxDisplayCart: "exclusive",
          taxTotalDisplay: "itemized",
          priceDisplaySuffix: "",
          expectedVersion: "[]",
        },
      })
    ).status,
  ).toBe(403);

  const [getTaxSettings] = taxSettingsOps();
  const baseContext: CmsOpContext = {
    actor: "api",
    request: new Request("https://store.example.test/api/cms/v1/ops"),
    access: publicContext(),
    session: {
      isAuthenticated: true,
      isAdmin: true,
      role: "admin",
      user: { id: "tax-admin" },
      permissions: ["content.read"],
    },
  };
  const rejectedContexts: Array<CmsOpContext> = [
    { ...baseContext, actor: "agent" },
    { ...baseContext, session: { ...baseContext.session, agent: "cms-agent" } },
    { ...baseContext, session: { ...baseContext.session, scope: { apiKeyId: "cms-key" } } },
    {
      ...baseContext,
      session: { ...baseContext.session, scope: { collections: [storeSettingsCollection.name] } },
    },
  ];
  for (const context of rejectedContexts) {
    await expect(getTaxSettings.run({}, context)).rejects.toMatchObject({ code: "FORBIDDEN" });
  }
});

it("rejects unknown pricing inputs and unsupported dynamic suffix tokens", async () => {
  const initialResponse = await op("tancommerceGetTaxSettings", { token: staff });
  const initial = z
    .object({ result: taxSettingsResultSchema })
    .parse(await initialResponse.json()).result;
  const commonInput = {
    calculationBasedOn: "shipping",
    shopTaxAddress: null,
    priceBasis: "exclusive",
    rounding: "line",
    taxDisplayShop: "exclusive",
    taxDisplayCart: "exclusive",
    taxTotalDisplay: "itemized",
    expectedVersion: initial.version,
  };
  const extraPricing = await op("tancommerceSaveTaxSettings", {
    token: staff,
    method: "POST",
    input: { ...commonInput, priceDisplaySuffix: "", taxRateCents: 500 },
  });
  expect(extraPricing.status).toBeGreaterThanOrEqual(400);
  const dynamicSuffix = await op("tancommerceSaveTaxSettings", {
    token: staff,
    method: "POST",
    input: { ...commonInput, priceDisplaySuffix: "{unknown_tax}" },
  });
  expect(dynamicSuffix.status).toBeGreaterThanOrEqual(400);
  expect(
    await (
      await getStorage()
    ).getDocument(storeSettingsCollection.name, "tax-calculation-based-on"),
  ).toBeNull();
  const supportedSuffix = await op("tancommerceSaveTaxSettings", {
    token: staff,
    method: "POST",
    input: { ...commonInput, priceDisplaySuffix: "{price_including_tax} / {price_excluding_tax}" },
  });
  expect(supportedSuffix.ok).toBe(true);
});

it("rejects non-atomic storage before saving tax settings", async () => {
  const storage = await getStorage();
  const original = Object.getOwnPropertyDescriptor(storage, "transactionMode");
  const transaction = vi.spyOn(storage, "transaction");
  try {
    for (const transactionMode of ["batch", "composite"] as const) {
      Object.defineProperty(storage, "transactionMode", {
        configurable: true,
        value: transactionMode,
      });
      const response = await op("tancommerceSaveTaxSettings", {
        token: staff,
        method: "POST",
        input: {
          calculationBasedOn: "shipping",
          shopTaxAddress: null,
          priceBasis: "exclusive",
          rounding: "line",
          taxDisplayShop: "exclusive",
          taxDisplayCart: "exclusive",
          taxTotalDisplay: "itemized",
          priceDisplaySuffix: "",
          expectedVersion: "[]",
        },
      });
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(await response.json()).toMatchObject({ error: { code: "NOT_CONFIGURED" } });
    }
    expect(transaction).not.toHaveBeenCalled();
  } finally {
    transaction.mockRestore();
    if (original) {
      Object.defineProperty(storage, "transactionMode", original);
    } else {
      Reflect.deleteProperty(storage, "transactionMode");
    }
  }
});

it("allows an authorized switch off without a base address and requires it on re-enable", async () => {
  const response = await op("tancommerceGetTaxSettings", { token: staff });
  const initial = z.object({ result: taxSettingsResultSchema }).parse(await response.json()).result;
  const input = {
    enabled: false,
    calculationBasedOn: "base",
    shopTaxAddress: null,
    priceBasis: "inclusive",
    rounding: "line",
    taxDisplayShop: "inclusive",
    taxDisplayCart: "inclusive",
    taxTotalDisplay: "itemized",
    priceDisplaySuffix: "",
    expectedVersion: initial.version,
  };
  const saved = await op("tancommerceSaveTaxSettings", { token: staff, method: "POST", input });
  expect(saved.status, await saved.clone().text()).toBe(200);
  const result = z.object({ result: taxSettingsResultSchema }).parse(await saved.json()).result;
  expect(result).toMatchObject({ enabled: false, checkoutReady: true });
  const storage = await getStorage();
  expect(
    (await storage.getDocument(storeSettingsCollection.name, "tax-enabled"))?.doc,
  ).toMatchObject({
    key: "tax_enabled",
    valueJson: "no",
    published: false,
  });
  const reenable = await op("tancommerceSaveTaxSettings", {
    token: staff,
    method: "POST",
    input: { ...input, enabled: true, expectedVersion: result.version },
  });
  expect(reenable.status).toBe(409);
  const stale = await op("tancommerceSaveTaxSettings", { token: staff, method: "POST", input });
  expect(stale.status).toBe(409);
  const denied = await op("tancommerceSaveTaxSettings", { token: viewer, method: "POST", input });
  expect(denied.status).toBe(403);
});
