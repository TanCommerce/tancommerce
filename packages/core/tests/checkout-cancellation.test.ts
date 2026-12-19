import { commitDocument, getAs } from "@tanstack/cms-core/server";
import { expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import {
  checkoutStatus,
  confirmShopper,
  context,
  op,
  otherShopper,
  owner,
  confirm,
  getQuoteVersion,
  setItem,
  setAdjustments,
  start,
  stripeFixture,
  writeVariant,
} from "./checkout-fixture.ts";

it("does not treat a completed zero-total order as an unpaid Stripe session", async () => {
  setAdjustments({ shipping: 0, discount: 2300, tax: 0 });
  await setItem(owner, "sand", 1);
  const confirmation = await confirm(
    owner,
    await getQuoteVersion(owner),
    "00000000-0000-4000-8000-000000000001",
  );
  expect(confirmation.status).toBe(200);
  const checkoutId = z
    .object({ result: z.object({ id: z.string(), status: z.literal("completed") }) })
    .parse(await confirmation.json()).result.id;
  const stripe = stripeFixture();
  const response = await op("tancommerceCancelCheckout", {
    token: owner,
    method: "POST",
    input: { checkoutId },
  });

  expect(await response.json()).toMatchObject({
    result: { checkoutId, outcome: "already_completed" },
  });
  expect(stripe.retrieved).toHaveLength(0);
  expect(stripe.expirations).toHaveLength(0);
}, 20_000);

it("keeps the reservation and session untouched when the scoped payment identity conflicts", async () => {
  await setItem(owner, "sand", 1);
  const checkout = await confirmShopper(owner);
  const stripe = stripeFixture();
  expect((await start(owner, checkout.id)).status).toBe(200);
  const attempt = await getAs(context, { collection: "checkout_attempt", id: checkout.id });
  await commitDocument("checkout_attempt", checkout.id, {
    ...attempt?.doc,
    providerIdentity: {
      provider: "stripe",
      account: "acct_other",
      environment: "test",
      reference: `tancommerce-${checkout.id}`,
      session: "cs_test_1",
    },
  });
  const response = await op("tancommerceCancelCheckout", {
    token: owner,
    method: "POST",
    input: { checkoutId: checkout.id },
  });
  expect(await response.json()).toMatchObject({ result: { outcome: "pending" } });
  expect(stripe.retrieved).toHaveLength(0);
  expect(stripe.expirations).toHaveLength(0);
  expect(
    (await getAs(context, { collection: "checkout_attempt", id: checkout.id }))?.doc
      .reservationState,
  ).toBe("held");
}, 20_000);

it("preserves holds on returns and releases only a verified expired unpaid Session", async () => {
  await writeVariant("sand", { inventory: 1 });
  await setItem(owner, "sand", 1);
  await setItem(otherShopper, "sand", 1);
  const checkout = await confirmShopper(owner);
  const stripe = stripeFixture();
  const cancel = (token?: string) =>
    op("tancommerceCancelCheckout", { token, method: "POST", input: { checkoutId: checkout.id } });
  expect((await cancel(undefined)).status).toBe(401);
  expect((await cancel(otherShopper)).status).toBe(404);
  expect(await (await cancel(owner)).json()).toMatchObject({ result: { outcome: "pending" } });
  expect((await start(owner, checkout.id)).status).toBe(200);
  expect(await (await checkoutStatus(owner, checkout.id)).json()).toMatchObject({
    result: { paymentStatus: "pending" },
  });
  expect(stripe.expirations).toHaveLength(0);
  const result = { result: { checkoutId: checkout.id, outcome: "cancelled" } };
  expect(await (await cancel(owner)).json()).toEqual(result);
  expect(await (await cancel(owner)).json()).toEqual(result);
  expect(stripe.expirations).toEqual(["cs_test_1"]);
  expect(
    (await getAs(context, { collection: "checkout_attempt", id: checkout.id }))?.doc,
  ).toMatchObject({
    reservationState: "released",
    releaseReason: "shopper_cancellation",
  });
  expect((await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory).toBe(
    1,
  );
  await confirmShopper(otherShopper);
});

it("keeps uncertain or delayed checkouts held and reports concurrent payment", async () => {
  await setItem(owner, "sand", 1);
  const checkout = await confirmShopper(owner);
  const stripe = stripeFixture();
  expect((await start(owner, checkout.id)).status).toBe(200);
  const [session] = stripe.created.values();
  const cancel = () =>
    op("tancommerceCancelCheckout", {
      token: owner,
      method: "POST",
      input: { checkoutId: checkout.id },
    });
  stripe.settings.expiration = "timeout";
  expect(await (await cancel()).json()).toMatchObject({ result: { outcome: "pending" } });
  session.status = "complete";
  expect(await (await cancel()).json()).toMatchObject({ result: { outcome: "pending" } });
  session.status = "open";
  stripe.settings.expiration = "paid";
  expect(await (await cancel()).json()).toMatchObject({ result: { outcome: "payment_detected" } });
  expect(
    (await getAs(context, { collection: "checkout_attempt", id: checkout.id }))?.doc
      .reservationState,
  ).toBe("held");
});

it("cancels an unpaid Stripe session after its deadline without affecting a replacement hold", async () => {
  await writeVariant("sand", { inventory: 1 });
  await setItem(owner, "sand", 1);
  await setItem(otherShopper, "sand", 1);
  const checkout = await confirmShopper(owner);
  const stripe = stripeFixture();
  expect((await start(owner, checkout.id)).status).toBe(200);
  const [session] = stripe.created.values();
  session.status = "expired";
  const time = vi.spyOn(Date, "now").mockReturnValue(Date.parse(checkout.expiresAt));
  try {
    const replacement = await confirmShopper(otherShopper);
    const response = await op("tancommerceCancelCheckout", {
      method: "POST",
      token: owner,
      input: { checkoutId: checkout.id },
    });
    expect(await response.json()).toMatchObject({ result: { outcome: "cancelled" } });
    expect(stripe.expirations).toHaveLength(0);
    expect(
      (await getAs(context, { collection: "checkout_attempt", id: replacement.id }))?.doc
        .reservationState,
    ).toBe("held");
    expect(
      (await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory,
    ).toBe(1);
  } finally {
    time.mockRestore();
  }
});
