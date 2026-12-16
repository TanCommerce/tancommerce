import { expect, it, vi } from "vite-plus/test";
import { createCmsApiHandler } from "@tanstack/cms-api/http";
import { commitDocument } from "@tanstack/cms-core/server";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { calculateCheckoutTax } from "tancommerce";
import type { TanCommerceOptions } from "tancommerce";
import {
  addToCart,
  setCheckoutDestination,
  setCheckoutShippingMethod,
} from "../src/checkout-host.ts";
import {
  cmsOperation,
  createCart,
  origin,
  setCheckoutAdjustmentsResolver,
} from "./checkout-host-fixture.ts";

it("passes a host checkout tax resolver into the storefront CMS quote", async () => {
  setCheckoutAdjustmentsResolver(({ items, coupon, currency }) => {
    const breakdown = calculateCheckoutTax({
      items,
      ...(coupon ? { coupon } : null),
      taxClassSlugs: [],
      rates: [{ id: "us-ca-standard", country: "US", region: "CA", priority: 1, rateBps: 1000 }],
      destination: { country: "US", region: "CA" },
      priceBasis: "exclusive",
      shipping: { amount: 0, taxClass: { mode: "none" } },
    });
    expect(currency).toBe("USD");
    return { shipping: 0, discount: 0, tax: breakdown.taxAmount, taxBreakdown: breakdown };
  });

  const cookie = await createCart();
  const quote = await cmsOperation("tancommerceGetCheckoutQuote", {}, cookie);
  expect(quote.status).toBe(200);
  expect(await quote.json()).toMatchObject({
    result: {
      adjustments: {
        tax: 230,
        taxBreakdown: {
          lines: [
            {
              variantId: "sand",
              amount: 2300,
              taxAmount: 230,
              grossAmount: 2530,
              taxes: [{ rateId: "us-ca-standard", amount: 230 }],
            },
          ],
          shipping: { amount: 0, taxAmount: 0 },
          taxAmount: 230,
        },
      },
      payableAmount: 2530,
    },
  });
});

it("fails closed when the host checkout adjustment resolver is unavailable", async () => {
  setCheckoutAdjustmentsResolver(() => null);
  const cookie = await createCart();
  const quote = await cmsOperation("tancommerceGetCheckoutQuote", {}, cookie);

  expect(quote.status).toBe(409);
  expect(await quote.json()).toMatchObject({
    error: { details: { reason: "ADJUSTMENTS_UNAVAILABLE" } },
  });
});

it("adds an item through a proxy using the public storefront origin", async () => {
  const response = await addToCart(
    new Request("http://container/checkout/cart", {
      method: "POST",
      headers: { origin },
      body: new URLSearchParams({ variantId: "sand" }),
    }),
  );
  expect(response.status).toBe(303);
  expect(response.headers.get("set-cookie")).toContain("; Secure");
}, 30_000);

it("saves the private shopper destination through the same-origin CMS operation", async () => {
  const cookie = await createCart();
  const destination = {
    country: "US",
    region: "CA",
    postcode: "94103",
    city: "San Francisco",
  };
  const resolveCheckoutAdjustments = vi.fn(() => ({ shipping: 0, discount: 0, tax: 0 }));
  setCheckoutAdjustmentsResolver(resolveCheckoutAdjustments);
  const response = await setCheckoutDestination(
    new Request(origin + "/checkout/destination", {
      method: "POST",
      headers: { origin, cookie, "content-type": "application/json" },
    }),
    destination,
  );
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ result: { checkoutDestination: destination } });

  const quote = await cmsOperation("tancommerceGetCheckoutQuote", {}, cookie);
  expect(quote.status).toBe(200);
  expect(resolveCheckoutAdjustments).toHaveBeenLastCalledWith(
    expect.objectContaining({ checkoutDestination: destination }),
  );

  const rejected = await setCheckoutDestination(
    new Request(origin + "/checkout/destination", {
      method: "POST",
      headers: { origin: "https://untrusted.example", cookie, "content-type": "application/json" },
    }),
    { country: "GB" },
  );
  expect(rejected.status).toBe(403);
}, 30_000);

it("stores a same-origin shipping choice and passes it to trusted server pricing", async () => {
  vi.stubEnv("TANCOMMERCE_CHECKOUT_DESTINATION_INPUT", "true");
  const cookie = await createCart();
  await commitDocument("shipping_zone", "united-states", {
    name: "United States",
    order: 0,
    locations: [{ type: "country", countryCode: "US" }],
    postcodes: [],
    published: false,
  });
  await commitDocument("shipping_method", "standard", {
    name: "Standard delivery",
    zone: "united-states",
    type: "flat",
    flatRateAmountMinor: 850,
    flatRateCurrency: "USD",
    enabled: true,
    published: false,
  });
  await cmsOperation(
    "tancommerceSetCheckoutDestination",
    { destination: { country: "US" } },
    cookie,
    "POST",
  );
  const resolveCheckoutAdjustments = vi.fn(
    (
      input: Parameters<
        NonNullable<NonNullable<TanCommerceOptions["stripeCheckout"]>["resolveAdjustments"]>
      >[0],
    ) => ({
      shipping: 850,
      discount: 0,
      tax: 0,
      shippingMethodId: input.shippingMethodId,
    }),
  );
  setCheckoutAdjustmentsResolver(resolveCheckoutAdjustments);

  const selected = await setCheckoutShippingMethod(
    new Request(origin + "/checkout/shipping", {
      method: "POST",
      headers: { origin, cookie, "content-type": "application/json" },
    }),
    "standard",
  );
  expect(selected.status).toBe(200);
  expect(await selected.json()).toMatchObject({ result: { shippingMethodId: "standard" } });
  const quote = await cmsOperation("tancommerceGetCheckoutQuote", {}, cookie);
  expect(quote.status).toBe(200);
  expect(resolveCheckoutAdjustments).toHaveBeenLastCalledWith(
    expect.objectContaining({ shippingMethodId: "standard" }),
  );
  expect(await quote.json()).toMatchObject({
    result: { adjustments: { shipping: 850, shippingMethodId: "standard" } },
  });

  const rejected = await setCheckoutShippingMethod(
    new Request(origin + "/checkout/shipping", {
      method: "POST",
      headers: {
        origin: "https://untrusted.example",
        cookie,
        "content-type": "application/json",
      },
    }),
    "standard",
  );
  expect(rejected.status).toBe(403);
}, 30_000);

it("allows the public origin to reach CMS checkout operations behind the proxy", async () => {
  const cookie = await createCart();
  const quote = z
    .object({ result: z.object({ version: z.string() }) })
    .parse(await (await cmsOperation("tancommerceGetCheckoutQuote", {}, cookie)).json());
  const response = await createCmsApiHandler()(
    new Request("http://container/api/cms/v1/ops/tancommerceConfirmCheckout", {
      method: "POST",
      headers: { origin, cookie, "content-type": "application/json" },
      body: JSON.stringify({ quoteVersion: quote.result.version, requestId: randomUUID() }),
    }),
  );
  expect(response.status).toBe(200);
  const rejected = await createCmsApiHandler()(
    new Request("http://container/api/cms/v1/ops/tancommerceConfirmCheckout", {
      method: "POST",
      headers: { origin: "https://untrusted.example", cookie, "content-type": "application/json" },
      body: JSON.stringify({ quoteVersion: quote.result.version, requestId: randomUUID() }),
    }),
  );
  expect(rejected.status).toBe(403);
}, 30_000);
