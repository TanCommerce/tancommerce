import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import {
  accessContext,
  closeStore,
  commitDocument,
  getAs,
  listAs,
  publicContext,
} from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { afterEach, expect, it } from "vite-plus/test";
import { createTancommerceDefinition, tancommerce } from "../src/index.ts";

let dataDir: string | undefined;

afterEach(async () => {
  await closeStore();
  if (dataDir) {
    await rm(dataDir, { recursive: true, force: true });
    dataDir = undefined;
  }
});

it("keeps shipping and tax configuration private while allowing staff access", async () => {
  dataDir = await mkdtemp(join(tmpdir(), "tancommerce-shipping-config-"));
  const commerceDefinition = createTancommerceDefinition({ cart: true });
  const definition = defineCmsDefinition({ collections: [], plugins: [commerceDefinition] });
  defineCms(definition, {
    blockTypes: [],
    dataDir,
    storage: createPgliteStorage,
    plugins: [tancommerce({ definition: commerceDefinition, resolveCartOwner: () => null })],
  });

  const settings = [
    {
      collection: "coupon",
      id: "private-coupon",
      doc: {
        code: "PRIVATE-FREE-SHIPPING",
        status: "active",
        discountType: "fixed_cart",
        amount: 0,
        excludeSaleItems: true,
        allowedBillingEmails: [{ email: "PRIVATE-BILLING-EMAIL@example.com" }],
        freeShipping: true,
        published: true,
      },
    },
    {
      collection: "shipping_zone",
      id: "private-zone",
      doc: {
        name: "Private zone",
        order: 0,
        locations: [{ type: "country", countryCode: "NG" }],
        postcodes: ["PRIVATE-SHIPPING-POSTCODE"],
        published: true,
      },
    },
    {
      collection: "shipping_method",
      id: "private-method",
      doc: {
        name: "Private method",
        zone: "private-zone",
        type: "flat",
        flatRateAmountMinor: 0,
        flatRateCostExpression: "10 + [qty]",
        flatRateCurrency: "USD",
        pickupCostMinor: 987_654,
        pickupCurrency: "USD",
        taxStatus: "none",
        order: 7,
        enabled: true,
        published: true,
      },
    },
    {
      collection: "tax_rate",
      id: "private-rate",
      doc: {
        name: "Private tax rate",
        country: "NG",
        region: "LA",
        rateBps: 750,
        priority: 1,
        taxClass: "reduced-rate",
        postcodes: [{ pattern: "PRIVATE-POSTCODE" }],
        cities: [{ city: "PRIVATE-CITY" }],
        compound: true,
        shipping: false,
        published: true,
      },
    },
    {
      collection: "store_settings",
      id: "private-setting",
      doc: { key: "taxRegistration", valueJson: "PRIVATE-TAX-REGISTRATION", published: true },
    },
    {
      collection: "store_settings",
      id: "coupon-enabled",
      doc: { key: "coupon_enabled", valueJson: "yes", published: true },
    },
    {
      collection: "store_settings",
      id: "tax-calculation-based-on",
      doc: { key: "tax_calculation_based_on", valueJson: "billing", published: true },
    },
    {
      collection: "store_settings",
      id: "shop-tax-address",
      doc: {
        key: "shop_tax_address",
        valueJson: '{"country":"US","region":"PRIVATE-BASE-TAX-ADDRESS"}',
        published: true,
      },
    },
    {
      collection: "store_settings",
      id: "prices-include-tax",
      doc: { key: "prices_include_tax", valueJson: "yes", published: true },
    },
  ] as const;

  for (const setting of settings) {
    await commitDocument(setting.collection, setting.id, setting.doc);
  }
  await expect(
    commitDocument("store_settings", "invalid-tax-basis", {
      key: "tax_calculation_based_on",
      valueJson: "customer",
    }),
  ).rejects.toThrow();
  await expect(
    commitDocument("store_settings", "invalid-shop-tax-address", {
      key: "shop_tax_address",
      valueJson: "not-json",
    }),
  ).rejects.toThrow();
  await expect(
    commitDocument("store_settings", "invalid-prices-include-tax", {
      key: "prices_include_tax",
      valueJson: "sometimes",
    }),
  ).rejects.toThrow();

  const staff = accessContext({
    mode: "edit",
    session: {
      isAuthenticated: true,
      isAdmin: true,
      role: "admin",
      user: { id: "staff" },
      permissions: ["content.read", "content.write", "content.publish"],
    },
  });

  for (const setting of settings) {
    let publicGet: Awaited<ReturnType<typeof getAs>> | undefined;
    let publicList: Awaited<ReturnType<typeof listAs>> | undefined;
    try {
      publicGet = await getAs(publicContext(), {
        collection: setting.collection,
        id: setting.id,
      });
    } catch {
      // An explicit denied read is an acceptable private outcome.
    }
    try {
      publicList = await listAs(publicContext(), { collection: setting.collection });
    } catch {
      // An explicit denied list is an acceptable private outcome.
    }

    const publicRead = JSON.stringify([publicGet, publicList]);
    for (const marker of [
      "PRIVATE-FREE-SHIPPING",
      "PRIVATE-BILLING-EMAIL@example.com",
      "excludeSaleItems",
      "Private zone",
      "PRIVATE-SHIPPING-POSTCODE",
      "Private method",
      "taxStatus",
      "10 + [qty]",
      "987654",
      "Private tax rate",
      "PRIVATE-BASE-TAX-ADDRESS",
      '"billing"',
      "PRIVATE-POSTCODE",
      "PRIVATE-CITY",
      "reduced-rate",
      "PRIVATE-TAX-REGISTRATION",
    ]) {
      expect(publicRead, `${setting.collection} must hide ${marker}`).not.toContain(marker);
    }

    await expect(
      getAs(staff, { collection: setting.collection, id: setting.id }),
    ).resolves.toMatchObject(
      setting.collection === "shipping_method"
        ? { id: setting.id, doc: { pickupCostMinor: 987_654, pickupCurrency: "USD" } }
        : { id: setting.id },
    );
  }

  await expect(getAs(staff, { collection: "coupon", id: "private-coupon" })).resolves.toMatchObject(
    {
      doc: {
        allowedBillingEmails: [{ email: "PRIVATE-BILLING-EMAIL@example.com" }],
        excludeSaleItems: true,
      },
    },
  );

  await expect(
    commitDocument("shipping_zone", "invalid-shipping-zone", {
      name: "Invalid country zone",
      order: 10,
      locations: [{ type: "country", countryCode: "NGA" }],
      postcodes: [],
      published: true,
    }),
  ).rejects.toThrow();

  await expect(
    commitDocument("shipping_method", "invalid-shipping-method-order", {
      name: "Invalid order",
      zone: "private-zone",
      type: "flat",
      order: -1,
      published: true,
    }),
  ).rejects.toThrow();
}, 30_000);

it("defaults legacy tax rates and rejects invalid matcher configuration", async () => {
  dataDir = await mkdtemp(join(tmpdir(), "tancommerce-tax-config-"));
  const commerceDefinition = createTancommerceDefinition({ cart: true });
  const definition = defineCmsDefinition({ collections: [], plugins: [commerceDefinition] });
  defineCms(definition, {
    blockTypes: [],
    dataDir,
    storage: createPgliteStorage,
    plugins: [tancommerce({ definition: commerceDefinition, resolveCartOwner: () => null })],
  });

  await commitDocument("tax_rate", "legacy-rate", {
    name: "Legacy rate",
    country: "NG",
    rateBps: 750,
    published: true,
  });

  const staff = accessContext({
    mode: "edit",
    session: {
      isAuthenticated: true,
      isAdmin: true,
      role: "admin",
      user: { id: "staff" },
      permissions: ["content.read", "content.write", "content.publish"],
    },
  });
  const legacyRate = await getAs(staff, { collection: "tax_rate", id: "legacy-rate" });
  expect(legacyRate).toMatchObject({
    doc: {
      taxClass: "",
      postcodes: [],
      cities: [],
      compound: false,
      shipping: true,
    },
  });

  const invalidRates = [
    { rateBps: -1 },
    { rateBps: 750.5 },
    { rateBps: 750, priority: -1 },
    { rateBps: 750, priority: 1.5 },
    { rateBps: 750, taxClass: "Reduced-Rate" },
    { rateBps: 750, postcodes: [{ pattern: " " }] },
    { rateBps: 750, cities: [{ city: "" }] },
  ];
  for (const [index, override] of invalidRates.entries()) {
    await expect(
      commitDocument("tax_rate", `invalid-rate-${index}`, {
        name: "Invalid rate",
        country: "NG",
        ...override,
        published: true,
      }),
    ).rejects.toThrow();
  }
}, 30_000);
