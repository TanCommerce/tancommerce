import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { closeStore, commitDocument, listAs, publicContext } from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { parseCatalogVariant } from "../src/catalog-variant.ts";
import { loadCatalogSelection } from "../src/cart-store.ts";
import { readCatalogProduct } from "../src/catalog.ts";
import { getCheckoutQuote } from "../src/checkout-quote.ts";
import { confirmCheckout } from "../src/checkout-store.ts";
import { getCart, setCartCurrency, setCartItem } from "../src/cart-store.ts";
import { saleMetadataDates, storeCalendarDateRange } from "../src/sale-pricing.ts";
import { createTancommerceDefinition, tancommerce } from "../src/index.ts";

let dataDir: string | undefined;

afterEach(async () => {
  vi.useRealTimers();
  await closeStore();
  if (dataDir) {
    await rm(dataDir, { recursive: true, force: true });
    dataDir = undefined;
  }
});

async function setup() {
  dataDir = await mkdtemp(join(tmpdir(), "tancommerce-sale-pricing-"));
  const definition = createTancommerceDefinition({ cart: true });
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    dataDir,
    storage: createPgliteStorage,
    plugins: [tancommerce({ definition, resolveCartOwner: () => "shopper" })],
  });
  await commitDocument("product", "cup", { title: "Cup", published: true });
}

async function addVariant(
  fields: {
    salePriceEnabled?: unknown;
    salePriceCents?: unknown;
    saleStartsOn?: unknown;
    additionalCurrencyPrices?: unknown;
    saleEndsOn?: unknown;
  } = {},
  id = "cup-variant",
) {
  await commitDocument("product_variant", id, {
    product: "cup",
    sku: id.toUpperCase(),
    currency: "USD",
    priceCents: 5000,
    inventory: 3,
    published: true,
    salePriceEnabled: typeof fields.salePriceCents === "number",
    ...fields,
    ...(typeof fields.salePriceCents === "number"
      ? { salePriceCents: String(fields.salePriceCents) }
      : null),
  });
}

it("maps inclusive store calendar dates to UTC instants across daylight-saving transitions", () => {
  expect(
    storeCalendarDateRange({
      startDate: "2026-03-08",
      endDate: "2026-03-08",
      timeZone: "America/New_York",
    }),
  ).toEqual({
    startInclusive: "2026-03-08T05:00:00.000Z",
    endExclusive: "2026-03-09T04:00:00.000Z",
  });
  expect(
    storeCalendarDateRange({
      startDate: "2026-11-01",
      endDate: "2026-11-01",
      timeZone: "America/New_York",
    }),
  ).toEqual({
    startInclusive: "2026-11-01T04:00:00.000Z",
    endExclusive: "2026-11-02T05:00:00.000Z",
  });
  expect(
    storeCalendarDateRange({
      startDate: "2026-02-30",
      endDate: "2026-03-01",
      timeZone: "UTC",
    }),
  ).toBeNull();
  expect(
    storeCalendarDateRange({
      startDate: "2026-03-02",
      endDate: "2026-03-01",
      timeZone: "UTC",
    }),
  ).toBeNull();
});

it("shows the active sale price in the public catalog and server-priced cart selection", async () => {
  await setup();
  await commitDocument("store_settings", "time-zone", {
    key: "time_zone",
    valueJson: "America/New_York",
    published: false,
  });
  await addVariant({ salePriceCents: 3500, saleStartsOn: "2026-12-17", saleEndsOn: "2026-12-17" });

  vi.useFakeTimers({ toFake: ["Date"] });
  const request = new Request("https://store.example.test");
  vi.setSystemTime(new Date("2026-12-17T04:59:59.999Z"));
  await setCartItem("shop", "shopper", "cup-variant", 1, request);
  vi.setSystemTime(new Date("2026-12-17T05:00:00.000Z"));
  await expect(readCatalogProduct("cup")).resolves.toMatchObject({
    variants: [
      {
        id: "cup-variant",
        price: { amount: 3500, currency: "USD" },
        regularPrice: { amount: 5000, currency: "USD" },
        onSale: true,
        saleDates: {
          start: "2026-12-17T05:00:00+00:00",
          end: "2026-12-18T04:59:59+00:00",
        },
      },
    ],
  });
  const publicVariants = await listAs(publicContext(), {
    collection: "product_variant",
    populate: false,
  });
  const publicSettings = await listAs(publicContext(), {
    collection: "store_settings",
    populate: false,
  });
  expect(JSON.stringify([publicVariants, publicSettings])).not.toContain("salePriceCents");
  expect(JSON.stringify([publicVariants, publicSettings])).not.toContain("saleStartsOn");
  expect(JSON.stringify([publicVariants, publicSettings])).not.toContain("America/New_York");
  await expect(loadCatalogSelection("cup-variant", 1)).resolves.toMatchObject({
    item: { unitAmount: 3500, currency: "USD" },
  });
  const saleQuote = await getCheckoutQuote("shop", "shopper", { request });
  expect(saleQuote).toMatchObject({
    subtotal: 3500,
    items: [{ unitAmount: 3500 }],
    priceChanges: [
      {
        variantId: "cup-variant",
        previous: { unitAmount: 5000, currency: "USD" },
        current: { unitAmount: 3500, currency: "USD" },
      },
    ],
  });

  await setCartItem("shop", "shopper", "cup-variant", 1, request);
  vi.setSystemTime(new Date("2026-12-18T04:59:59.999Z"));
  const finalSaleQuote = await getCheckoutQuote("shop", "shopper", { request });
  expect(finalSaleQuote).toMatchObject({ subtotal: 3500, items: [{ unitAmount: 3500 }] });

  vi.setSystemTime(new Date("2026-12-18T05:00:00.000Z"));
  const expiredSale = await readCatalogProduct("cup");
  expect(expiredSale?.variants[0]).toMatchObject({ price: { amount: 5000, currency: "USD" } });
  expect(expiredSale?.variants[0]).not.toHaveProperty("onSale");
  expect(expiredSale?.variants[0]).not.toHaveProperty("regularPrice");
  await expect(loadCatalogSelection("cup-variant", 1)).resolves.toMatchObject({
    item: { unitAmount: 5000, currency: "USD" },
  });
  const expiredQuote = await getCheckoutQuote("shop", "shopper", { request });
  expect(expiredQuote).toMatchObject({
    subtotal: 5000,
    items: [{ unitAmount: 5000 }],
    priceChanges: [
      {
        variantId: "cup-variant",
        previous: { unitAmount: 3500, currency: "USD" },
        current: { unitAmount: 5000, currency: "USD" },
      },
    ],
  });
}, 30_000);

it("starts at the store-local start date, expires after the store-local end date, and defaults legacy stores to UTC", async () => {
  await setup();
  await addVariant({ salePriceCents: 3500, saleStartsOn: "2026-12-17", saleEndsOn: "2026-12-17" });
  vi.useFakeTimers({ toFake: ["Date"] });

  vi.setSystemTime(new Date("2026-12-16T23:59:59.999Z"));
  await expect(readCatalogProduct("cup")).resolves.toMatchObject({
    variants: [{ price: { amount: 5000, currency: "USD" } }],
  });
  vi.setSystemTime(new Date("2026-12-17T00:00:00.000Z"));
  await expect(readCatalogProduct("cup")).resolves.toMatchObject({
    variants: [{ price: { amount: 3500, currency: "USD" }, onSale: true }],
  });
  vi.setSystemTime(new Date("2026-12-18T00:00:00.000Z"));
  await expect(readCatalogProduct("cup")).resolves.toMatchObject({
    variants: [{ price: { amount: 5000, currency: "USD" } }],
  });
}, 30_000);

it("rejects sale prices that are invalid or not below the regular price", async () => {
  await setup();
  for (const salePriceCents of [5000, 5001, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    await expect(
      addVariant({ salePriceCents }, `invalid-${String(salePriceCents)}`),
    ).rejects.toThrow();
  }
  await addVariant({ salePriceCents: 3500 });
  await expect(
    commitDocument("product_variant", "cup-variant", {
      product: "cup",
      sku: "CUP-VARIANT",
      currency: "USD",
      priceCents: 3000,
      salePriceEnabled: true,
      salePriceCents: "3500",
      inventory: 3,
      published: true,
    }),
  ).rejects.toThrow();
});

it("supports a deliberately enabled free sale without treating a missing price as zero", async () => {
  await setup();
  await addVariant({ salePriceEnabled: true, salePriceCents: "0" });

  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-17T12:00:00.000Z"));
  await expect(readCatalogProduct("cup")).resolves.toMatchObject({
    variants: [
      {
        price: { amount: 0, currency: "USD" },
        regularPrice: { amount: 5000, currency: "USD" },
        onSale: true,
      },
    ],
  });
  await expect(loadCatalogSelection("cup-variant", 1)).resolves.toMatchObject({
    item: { unitAmount: 0, currency: "USD" },
  });
});

it("rejects malformed dates and a sale window whose start is after its end", async () => {
  await setup();
  await expect(
    addVariant({ salePriceCents: 3500, saleStartsOn: "2026-02-30" }, "bad-date"),
  ).rejects.toThrow();
  await expect(
    addVariant(
      { salePriceCents: 3500, saleStartsOn: "2026-12-18", saleEndsOn: "2026-12-17" },
      "reversed-window",
    ),
  ).rejects.toThrow();
});

it("rejects unsupported store time zones rather than silently pricing in a different zone", async () => {
  await setup();
  await expect(
    commitDocument("store_settings", "time-zone", {
      key: "time_zone",
      valueJson: "Mars/Imaginary",
      published: false,
    }),
  ).rejects.toThrow();
}, 15_000);

it("maps optional sale metadata boundaries across DST and rejects invalid dates", () => {
  expect(
    saleMetadataDates({
      startsOn: "2026-03-08",
      endsOn: "2026-03-08",
      timeZone: "America/New_York",
    }),
  ).toEqual({
    start: "2026-03-08T05:00:00+00:00",
    end: "2026-03-09T03:59:59+00:00",
  });
  expect(saleMetadataDates({ startsOn: "2026-02-30", timeZone: "UTC" })).toEqual({});
  expect(saleMetadataDates({ endsOn: "2026-12-17", timeZone: "invalid" })).toEqual({});
});

it("publishes fixed additional currency prices and resolves only explicitly configured amounts", async () => {
  await setup();
  await addVariant({ additionalCurrencyPrices: [{ currency: "EUR", amount: 4200 }] });
  expect(await readCatalogProduct("cup")).toMatchObject({
    variants: [
      {
        price: { currency: "USD", amount: 5000 },
        additionalCurrencyPrices: [{ currency: "EUR", amount: 4200 }],
      },
    ],
  });
  const variant = {
    id: "cup-variant",
    doc: {
      product: "cup",
      sku: "CUP",
      inventory: 3,
      currency: "USD",
      priceCents: 5000,
      additionalCurrencyPrices: [{ currency: "EUR", amount: 0 }],
    },
  };
  expect(parseCatalogVariant(variant, { requestedCurrency: "EUR" })).toMatchObject({
    currency: "EUR",
    amount: 0,
  });
  expect(parseCatalogVariant(variant, { requestedCurrency: "GBP" })).toBeNull();
});

it("persists a shopper's chosen currency and reprices cart updates and checkout quotes", async () => {
  await setup();
  await addVariant({ additionalCurrencyPrices: [{ currency: "EUR", amount: 4200 }] });
  await addVariant({}, "usd-only");
  const request = new Request("https://store.example.test");
  await setCartItem("shop", "shopper", "cup-variant", 1, request);
  const previous = await getCheckoutQuote("shop", "shopper", { request });

  await expect(setCartCurrency("shop", "shopper", "EUR", request)).resolves.toMatchObject({
    currency: "EUR",
    items: [{ currency: "EUR", unitAmount: 4200 }],
  });
  await expect(setCartCurrency("shop", "shopper", "GBP", request)).rejects.toMatchObject({
    code: "CONFLICT",
  });
  await expect(setCartItem("shop", "shopper", "usd-only", 1, request)).rejects.toMatchObject({
    code: "CONFLICT",
  });
  await expect(
    confirmCheckout("shop", "shopper", previous.version, randomUUID(), { request }),
  ).rejects.toMatchObject({ details: { reason: "QUOTE_CHANGED" } });
  await setCartItem("shop", "shopper", "cup-variant", 2, request);
  const current = await getCheckoutQuote("shop", "shopper", { request });
  expect(current).toMatchObject({ currency: "EUR", subtotal: 8400 });
  expect(current.version).not.toBe(previous.version);
  await setCartItem("shop", "shopper", "cup-variant", 0, request);
  await expect(getCart("shop", "shopper")).resolves.toMatchObject({ items: [], currency: "EUR" });
  await expect(getCart("shop", "other")).resolves.toMatchObject({ items: [], currency: null });
});
