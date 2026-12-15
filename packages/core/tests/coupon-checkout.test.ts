import { commitDocument, getAs, listAs, publicContext } from "@tanstack/cms-core/server";
import { expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import {
  checkoutEvent,
  confirm,
  context,
  getQuoteVersion,
  otherShopper,
  op,
  owner,
  providerVerify,
  setItem,
  start,
  stripeFixture,
  webhookSecret,
  webhook,
  writeVariant,
} from "./checkout-fixture.ts";

async function createCoupon(
  id: string,
  input: {
    code: string;
    discountType: "percent" | "fixed_product" | "fixed_cart";
    amount: number;
    currency?: string;
    status?: "active" | "disabled";
    expiresAt?: string;
  },
) {
  await commitDocument("coupon", id, { status: "active", ...input, published: false });
}

it("applies a private percentage coupon from server-owned rules to the reviewed quote", async () => {
  await createCoupon("summer", {
    code: " save10 ",
    discountType: "percent",
    amount: 1000,
  });
  expect((await setItem(owner, "sand", 1)).status).toBe(200);
  expect((await setItem(owner, "slate", 1)).status).toBe(200);

  const applied = await op("tancommerceApplyCoupon", {
    token: owner,
    method: "POST",
    input: { code: " save10 " },
  });
  expect(applied.status).toBe(200);
  expect(await applied.json()).toMatchObject({
    result: { couponCode: "SAVE10" },
  });

  const quoteResponse = await op("tancommerceGetCheckoutQuote", { token: owner });
  expect(quoteResponse.status).toBe(200);
  const quote = z
    .object({
      result: z.object({
        subtotal: z.number(),
        payableAmount: z.number(),
        adjustments: z.object({ shipping: z.number(), discount: z.number(), tax: z.number() }),
        coupon: z.object({
          code: z.string(),
          discountType: z.enum(["percent", "fixed_product", "fixed_cart"]),
          discount: z.number(),
          lineDiscounts: z.array(z.object({ variantId: z.string(), amount: z.number() })),
        }),
      }),
    })
    .parse(await quoteResponse.json()).result;
  expect(quote).toMatchObject({
    subtotal: 4600,
    adjustments: { shipping: 0, discount: 460, tax: 0 },
    payableAmount: 4140,
    coupon: {
      code: "SAVE10",
      discountType: "percent",
      discount: 460,
      lineDiscounts: [
        { variantId: "sand", amount: 230 },
        { variantId: "slate", amount: 230 },
      ],
    },
  });

  const publicCoupons = await listAs(publicContext(), { collection: "coupon", populate: false });
  expect(publicCoupons.items).toEqual([]);
  expect(await getAs(publicContext(), { collection: "coupon", id: "summer" })).toBeNull();
  const otherCart = z
    .object({ result: z.record(z.string(), z.unknown()) })
    .parse(await (await op("tancommerceGetCart", { token: otherShopper })).json());
  expect(otherCart.result).not.toHaveProperty("couponCode");
}, 30_000);

it("normalizes coupon codes before uniqueness checks and rejects client price fields", async () => {
  await createCoupon("normalized", {
    code: " ｓｕｍｍｅｒ ",
    discountType: "percent",
    amount: 1000,
  });
  await expect(
    createCoupon("duplicate-normalized", {
      code: "SUMMER",
      discountType: "percent",
      amount: 1000,
    }),
  ).rejects.toThrow();
  await setItem(owner, "sand", 1);
  const response = await op("tancommerceApplyCoupon", {
    token: owner,
    method: "POST",
    input: { code: " summer ", amount: 1 },
  });
  expect(response.status).toBe(400);
});

it("matches WooCommerce fixed-product and fixed-cart allocation examples", async () => {
  await writeVariant("sand", { priceCents: 2000, inventory: 10 });
  await writeVariant("slate", { priceCents: 2000, inventory: 10 });
  await writeVariant("third", { priceCents: 2000, inventory: 10 });
  await setItem(owner, "sand", 3);
  await createCoupon("per-item", {
    code: "FIXED-ITEM",
    discountType: "fixed_product",
    amount: 1000,
    currency: "USD",
  });

  expect(
    (
      await op("tancommerceApplyCoupon", {
        token: owner,
        method: "POST",
        input: { code: "FIXED-ITEM" },
      })
    ).status,
  ).toBe(200);
  let quote = z
    .object({
      result: z.object({
        adjustments: z.object({ discount: z.number() }),
        coupon: z.object({
          lineDiscounts: z.array(z.object({ variantId: z.string(), amount: z.number() })),
        }),
      }),
    })
    .parse(await (await op("tancommerceGetCheckoutQuote", { token: owner })).json()).result;
  expect(quote.adjustments.discount).toBe(3000);
  expect(quote.coupon.lineDiscounts).toEqual([{ variantId: "sand", amount: 3000 }]);

  const removed = await op("tancommerceRemoveCoupon", { token: owner, method: "POST", input: {} });
  expect(removed.status).toBe(200);
  await setItem(owner, "sand", 1);
  await setItem(owner, "slate", 1);
  await setItem(owner, "third", 1);
  await createCoupon("fixed-cart", {
    code: "CART-10",
    discountType: "fixed_cart",
    amount: 1000,
    currency: "USD",
  });
  const cartCoupon = await op("tancommerceApplyCoupon", {
    token: owner,
    method: "POST",
    input: { code: "CART-10" },
  });
  expect(cartCoupon.status).toBe(200);
  quote = z
    .object({
      result: z.object({
        adjustments: z.object({ discount: z.number() }),
        coupon: z.object({
          lineDiscounts: z.array(z.object({ variantId: z.string(), amount: z.number() })),
        }),
      }),
    })
    .parse(await (await op("tancommerceGetCheckoutQuote", { token: owner })).json()).result;
  expect(quote.adjustments.discount).toBe(1000);
  expect(quote.coupon.lineDiscounts).toEqual([
    { variantId: "sand", amount: 334 },
    { variantId: "slate", amount: 333 },
    { variantId: "third", amount: 333 },
  ]);
}, 30_000);

it("rejects unknown, disabled, expired and mixed-currency coupons without storing them", async () => {
  await setItem(owner, "sand", 1);
  await createCoupon("disabled", {
    code: "DISABLED",
    discountType: "percent",
    amount: 1000,
    status: "disabled",
  });
  await createCoupon("expired", {
    code: "EXPIRED",
    discountType: "percent",
    amount: 1000,
    expiresAt: new Date(Date.now() - 60_000).toISOString(),
  });
  await createCoupon("foreign", {
    code: "FOREIGN",
    discountType: "fixed_cart",
    amount: 100,
    currency: "EUR",
  });
  await expect(
    createCoupon("invalid-percent", {
      code: "TOO-MUCH",
      discountType: "percent",
      amount: 10_001,
    }),
  ).rejects.toThrow("Percentage coupons cannot exceed 100 percent.");

  for (const code of ["MISSING", "DISABLED", "EXPIRED", "FOREIGN"]) {
    const response = await op("tancommerceApplyCoupon", {
      token: owner,
      method: "POST",
      input: { code },
    });
    expect(response.status).toBe(409);
    expect(
      z.object({ error: z.object({ message: z.string() }) }).parse(await response.json()).error
        .message,
    ).toBe("This coupon could not be applied to your cart.");
  }
  const cart = z
    .object({ result: z.record(z.string(), z.unknown()) })
    .parse(await (await op("tancommerceGetCart", { token: owner })).json());
  expect(cart.result.items).toMatchObject([{ variantId: "sand" }]);
  expect(cart.result).not.toHaveProperty("couponCode");
}, 30_000);

it("revalidates changed coupon rules and carries the accepted discount into a paid order", async () => {
  const stripe = stripeFixture();
  await setItem(owner, "sand", 2);
  await createCoupon("update-me", {
    code: "CHANGING",
    discountType: "percent",
    amount: 1000,
  });
  expect(
    (
      await op("tancommerceApplyCoupon", {
        token: owner,
        method: "POST",
        input: { code: "CHANGING" },
      })
    ).status,
  ).toBe(200);
  const reviewedVersion = await getQuoteVersion(owner);
  await commitDocument("coupon", "update-me", {
    code: "CHANGING",
    status: "active",
    discountType: "percent",
    amount: 2000,
    published: false,
  });

  const stale = await confirm(owner, reviewedVersion, crypto.randomUUID());
  expect(stale.status).toBe(409);
  expect(
    z
      .object({ error: z.object({ details: z.object({ reason: z.string() }).optional() }) })
      .parse(await stale.json()).error.details,
  ).toMatchObject({ reason: "QUOTE_CHANGED" });

  const currentVersion = await getQuoteVersion(owner);
  const confirmed = await confirm(owner, currentVersion, crypto.randomUUID());
  expect(confirmed.status).toBe(200);
  const checkout = z
    .object({
      result: z.object({
        id: z.string(),
        payableAmount: z.number(),
        adjustments: z.object({ discount: z.number() }),
      }),
    })
    .parse(await confirmed.json()).result;
  expect(checkout).toMatchObject({ payableAmount: 3680, adjustments: { discount: 920 } });

  const started = await start(owner, checkout.id);
  expect(started.status).toBe(200);
  const session = [...stripe.created.values()][0];
  expect(session).toBeDefined();
  if (!session) {
    throw new Error("Stripe checkout session was not created.");
  }
  expect(session.amount_total).toBe(3680);
  stripe.capture(session);
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  const settled = await webhook(checkoutEvent("evt_couponpaid", session));
  expect(settled.status).toBe(204);

  const order = await getAs(context, { collection: "order", id: checkout.id });
  expect(order?.doc).toMatchObject({
    amount: 3680,
    pricingSnapshot: {
      adjustments: { discount: 920 },
      payableAmount: 3680,
      coupon: { code: "CHANGING", discount: 920 },
    },
  });
}, 30_000);

it("persists the same confirmed pricing snapshot for a verified alternate provider", async () => {
  await setItem(owner, "sand", 1);
  await createCoupon("provider-coupon", {
    code: "PROVIDER10",
    discountType: "percent",
    amount: 1000,
  });
  expect(
    (
      await op("tancommerceApplyCoupon", {
        token: owner,
        method: "POST",
        input: { code: "PROVIDER10" },
      })
    ).status,
  ).toBe(200);
  const checkout = await confirm(owner, await getQuoteVersion(owner), crypto.randomUUID());
  expect(checkout.status).toBe(200);
  const checkoutId = z.object({ result: z.object({ id: z.string() }) }).parse(await checkout.json())
    .result.id;
  const started = await op("tancommerceStartProviderCheckout", {
    token: owner,
    method: "POST",
    input: { checkoutId, customerEmail: "buyer@example.com" },
  });
  expect(started.status).toBe(200);
  const reconciled = await op("tancommerceReconcileProviderCheckout", {
    token: owner,
    method: "POST",
    input: { checkoutId },
  });
  expect(reconciled.status).toBe(200);
  expect(providerVerify).toHaveBeenCalledWith(
    expect.objectContaining({ amount: { amount: 2070, currency: "USD" } }),
  );
  expect(
    z.object({ result: z.object({ status: z.string() }) }).parse(await reconciled.json()),
  ).toMatchObject({ result: { status: "paid" } });
  const order = await getAs(context, { collection: "order", id: checkoutId });
  expect(order?.doc).toMatchObject({
    amount: 2070,
    pricingSnapshot: {
      adjustments: { discount: 230 },
      payableAmount: 2070,
      coupon: { code: "PROVIDER10", discount: 230 },
    },
  });
}, 30_000);
