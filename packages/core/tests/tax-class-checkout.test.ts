import { commitDocument, deleteDocument } from "@tanstack/cms-core/server";
import { expect, it, vi } from "vite-plus/test";
import { getCheckoutQuote } from "../src/checkout-quote.ts";
import { calculateCheckoutTax } from "../src/tax-checkout.ts";
import type { StripeCheckoutOptions } from "../src/types.ts";
import { owner, origin, setItem } from "./checkout-fixture.ts";

it("accepts a published product tax class and passes its slug to trusted pricing", async () => {
  await commitDocument("tax_class", "reduced-class", {
    name: "Reduced rate",
    slug: "reduced-rate",
    published: true,
  });
  await commitDocument("product", "mug", {
    title: "Mug",
    taxClass: "reduced-rate",
    published: true,
  });
  await setItem(owner, "sand", 1);
  const resolveAdjustments = vi.fn(async () => ({ shipping: 0, discount: 0, tax: 0 }));

  const quote = await getCheckoutQuote("tancommerce", "shopper:first", {
    request: new Request(origin),
    resolveAdjustments,
  });

  expect(quote.items).toHaveLength(1);
  expect(resolveAdjustments).toHaveBeenCalledWith(
    expect.objectContaining({
      shippingTaxClass: { mode: "inherit", classOrder: ["reduced-rate"] },
      items: [
        expect.objectContaining({
          taxStatus: "taxable",
          taxClass: "reduced-rate",
          lineSubtotal: 2300,
        }),
      ],
    }),
  );
});

it("passes the private store shipping-tax setting and invalidates a quote when it changes", async () => {
  await commitDocument("tax_class", "reduced-class", {
    name: "Reduced rate",
    slug: "reduced-rate",
    order: 10,
    published: true,
  });
  await setItem(owner, "sand", 1);
  const resolveAdjustments = vi.fn(async () => ({ shipping: 0, discount: 0, tax: 0 }));

  const inheritedQuote = await getCheckoutQuote("tancommerce", "shopper:first", {
    request: new Request(origin),
    resolveAdjustments,
  });
  expect(resolveAdjustments).toHaveBeenLastCalledWith(
    expect.objectContaining({
      shippingTaxClass: { mode: "inherit", classOrder: ["reduced-rate"] },
    }),
  );

  await commitDocument("store_settings", "shipping-tax-class", {
    key: "shipping_tax_class",
    valueJson: "class:reduced-rate",
    published: false,
  });
  const explicitClassQuote = await getCheckoutQuote("tancommerce", "shopper:first", {
    request: new Request(origin),
    resolveAdjustments,
  });

  expect(resolveAdjustments).toHaveBeenLastCalledWith(
    expect.objectContaining({ shippingTaxClass: { mode: "class", slug: "reduced-rate" } }),
  );
  expect(explicitClassQuote.version).not.toBe(inheritedQuote.version);
});

it("fails before trusted pricing when a product references a missing or draft tax class", async () => {
  await commitDocument("tax_class", "draft-class", {
    name: "Draft rate",
    slug: "draft-rate",
    published: false,
  });
  await commitDocument("product", "mug", {
    title: "Mug",
    taxClass: "draft-rate",
    published: true,
  });
  await setItem(owner, "sand", 1);

  await expect(
    getCheckoutQuote("tancommerce", "shopper:first", { request: new Request(origin) }),
  ).rejects.toMatchObject({
    code: "CONFLICT",
    details: { reason: "TAX_CLASS_UNAVAILABLE" },
  });
});

it("keeps checkout available for a product whose tax class was removed", async () => {
  await commitDocument("tax_class", "retired-class", {
    name: "Retired rate",
    slug: "retired-rate",
    published: true,
  });
  await commitDocument("product", "mug", {
    title: "Mug",
    taxClass: "retired-rate",
    published: true,
  });
  await setItem(owner, "sand", 1);
  await deleteDocument("tax_class", "retired-class");
  const resolveAdjustments = vi.fn(async () => ({ shipping: 0, discount: 0, tax: 0 }));

  const quote = await getCheckoutQuote("tancommerce", "shopper:first", {
    request: new Request(origin),
    resolveAdjustments,
  });

  expect(quote.items).toHaveLength(1);
  expect(resolveAdjustments).toHaveBeenCalledWith(
    expect.objectContaining({
      items: [expect.objectContaining({ taxClass: "retired-rate", lineSubtotal: 2300 })],
    }),
  );
});

it("rejects shipping tax calculated with a class outside the stored cart policy", async () => {
  await commitDocument("tax_class", "reduced-class", {
    name: "Reduced rate",
    slug: "reduced-rate",
    order: 0,
    published: true,
  });
  await commitDocument("product", "mug", {
    title: "Mug",
    taxClass: "reduced-rate",
    published: true,
  });
  await setItem(owner, "sand", 1);
  let useIncorrectStandardShippingClass = false;
  const resolveAdjustments = vi.fn(
    async ({
      items,
      shippingTaxClass,
    }: Parameters<NonNullable<StripeCheckoutOptions["resolveAdjustments"]>>[0]) => {
      const taxBreakdown = calculateCheckoutTax({
        items,
        taxClassSlugs: ["reduced-rate"],
        rates: [
          { id: "standard-us", country: "US", region: "CA", priority: 1, rateBps: 1000 },
          {
            id: "reduced-us",
            country: "US",
            region: "CA",
            priority: 1,
            taxClass: "reduced-rate",
            rateBps: 500,
          },
        ],
        destination: { country: "US", region: "CA" },
        priceBasis: "exclusive",
        shipping: {
          amount: 500,
          taxClass: useIncorrectStandardShippingClass
            ? { mode: "class", slug: "" }
            : shippingTaxClass,
        },
      });
      return {
        shipping: 500,
        discount: 0,
        tax: taxBreakdown.taxAmount,
        taxBreakdown,
      };
    },
  );

  const validQuote = await getCheckoutQuote("tancommerce", "shopper:first", {
    request: new Request(origin),
    resolveAdjustments,
  });
  expect(validQuote.adjustments.tax).toBe(140);
  expect(validQuote.adjustments.taxBreakdown?.shipping).toMatchObject({
    taxClass: "reduced-rate",
    amount: 500,
    taxAmount: 25,
  });

  // The host resolver now ignores the inherited reduced-rate class from trusted pricing input.
  useIncorrectStandardShippingClass = true;
  await expect(
    getCheckoutQuote("tancommerce", "shopper:first", {
      request: new Request(origin),
      resolveAdjustments,
    }),
  ).rejects.toMatchObject({
    code: "CONFLICT",
    details: { reason: "TAX_BREAKDOWN_INVALID" },
  });
});

it("rejects shipping tax when no cart item selects an inherited shipping tax class", async () => {
  await commitDocument("product", "mug", {
    title: "Mug",
    taxStatus: "none",
    published: true,
  });
  await setItem(owner, "sand", 1);

  await expect(
    getCheckoutQuote("tancommerce", "shopper:first", {
      request: new Request(origin),
      resolveAdjustments: async () => ({
        shipping: 500,
        discount: 0,
        tax: 50,
        taxBreakdown: {
          priceBasis: "exclusive",
          lines: [
            {
              variantId: "sand",
              taxClass: "",
              amount: 2300,
              netAmount: 2300,
              taxes: [],
              taxAmount: 0,
              grossAmount: 2300,
            },
          ],
          shipping: {
            taxClass: null,
            amount: 500,
            netAmount: 500,
            taxes: [{ rateId: "standard-us", amount: 50 }],
            taxAmount: 50,
            grossAmount: 550,
          },
          taxAmount: 50,
        },
      }),
    }),
  ).rejects.toMatchObject({
    code: "CONFLICT",
    details: { reason: "TAX_BREAKDOWN_INVALID" },
  });
});

it("binds quotes to the tax switch and rejects tax from a custom resolver when disabled", async () => {
  await setItem(owner, "sand", 1);
  const request = new Request(origin);
  const resolveAdjustments = vi.fn(async () => ({ shipping: 0, discount: 0, tax: 0 }));
  const before = await getCheckoutQuote("tancommerce", "shopper:first", {
    request,
    resolveAdjustments,
  });
  await commitDocument("store_settings", "tax-enabled", {
    key: "tax_enabled",
    valueJson: "no",
    published: false,
  });
  const after = await getCheckoutQuote("tancommerce", "shopper:first", {
    request,
    resolveAdjustments,
  });
  expect(after.version).not.toBe(before.version);
  await expect(
    getCheckoutQuote("tancommerce", "shopper:first", {
      request,
      resolveAdjustments: async () => ({ shipping: 0, discount: 0, tax: 100 }),
    }),
  ).rejects.toMatchObject({ code: "CONFLICT", details: { reason: "STORE_TAX_DISABLED" } });
});
