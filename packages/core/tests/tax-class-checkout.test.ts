import { commitDocument } from "@tanstack/cms-core/server";
import { expect, it, vi } from "vite-plus/test";
import { getCheckoutQuote } from "../src/checkout-quote.ts";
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
