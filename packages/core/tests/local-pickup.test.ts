import { randomUUID } from "node:crypto";
import { commitDocument, listAs } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import {
  confirm,
  context,
  op,
  owner,
  quoteVersion,
  resolveAdjustment,
  setAdjustments,
  setCheckoutAdjustmentResolverEnabled,
  setItem,
} from "./checkout-fixture.ts";

async function getQuote() {
  return op("tancommerceGetCheckoutQuote", { token: owner });
}

async function configurePickup(
  overrides: {
    pickupCostMinor?: number;
    pickupCurrency?: string;
    taxStatus?: "taxable" | "none";
    zone?: string;
  } = {},
) {
  const zone = overrides.zone ?? "pickup-zone";
  await commitDocument("shipping_zone", zone, {
    name: "Pickup zone",
    order: 0,
    locations: [{ type: "country", countryCode: "US" }],
    published: false,
  });
  await commitDocument("shipping_method", "pickup", {
    name: "Collect from store",
    zone,
    type: "pickup",
    pickupCostMinor: overrides.pickupCostMinor ?? 0,
    ...(overrides.pickupCurrency ? { pickupCurrency: overrides.pickupCurrency } : null),
    taxStatus: overrides.taxStatus ?? "taxable",
    enabled: true,
    published: false,
  });
  await setItem(owner, "sand", 1);
  const destination = await op("tancommerceSetCheckoutDestination", {
    token: owner,
    method: "POST",
    input: { destination: { country: "US" } },
  });
  expect(destination.status).toBe(200);
}

it("discovers, selects, and prices a configured pickup method without exposing its settings", async () => {
  await configurePickup({ pickupCostMinor: 425, pickupCurrency: "USD", taxStatus: "none" });
  setCheckoutAdjustmentResolverEnabled(false);

  const available = await getQuote();
  expect(available.status).toBe(200);
  const availableBody = await available.json();
  expect(availableBody).toMatchObject({
    result: {
      shippingMethodRequired: true,
      shippingMethods: [{ id: "pickup", name: "Collect from store", amount: 425, currency: "USD" }],
      unsupportedShippingMethodCount: 0,
    },
  });
  expect(JSON.stringify(availableBody)).not.toContain("pickupCostMinor");
  expect(JSON.stringify(availableBody)).not.toContain("pickupCurrency");

  const selected = await op("tancommerceSetCheckoutShippingMethod", {
    token: owner,
    method: "POST",
    input: { shippingMethodId: "pickup" },
  });
  expect(selected.status).toBe(200);
  expect(
    (
      await op("tancommerceSetCheckoutShippingMethod", {
        token: owner,
        method: "POST",
        input: { shippingMethodId: "pickup", amount: 1 },
      })
    ).status,
  ).toBe(400);
  const reviewed = await getQuote();
  expect(reviewed.status).toBe(200);
  const reviewedBody = await reviewed.json();
  expect(reviewedBody).toMatchObject({
    result: {
      adjustments: { shipping: 425, shippingMethodId: "pickup" },
      payableAmount: 2725,
    },
  });

  await commitDocument("shipping_method", "pickup", {
    name: "Collect from store",
    zone: "pickup-zone",
    type: "pickup",
    pickupCostMinor: 525,
    pickupCurrency: "USD",
    taxStatus: "none",
    enabled: true,
    published: false,
  });
  const staleConfirmation = await confirm(owner, quoteVersion(reviewedBody), randomUUID());
  expect(staleConfirmation.status).toBe(409);
  expect(await staleConfirmation.json()).toMatchObject({
    error: { details: { reason: "QUOTE_CHANGED" } },
  });
  expect((await listAs(context, { collection: "checkout_attempt" })).items).toHaveLength(0);
});

it("does not expose pickup costs configured in another cart currency", async () => {
  await configurePickup({ pickupCostMinor: 425, pickupCurrency: "EUR" });

  const quote = await getQuote();
  expect(quote.status).toBe(200);
  expect(await quote.json()).toMatchObject({
    result: {
      shippingMethods: [],
      unsupportedShippingMethodCount: 1,
    },
  });
});

it("validates pickup pricing through the host resolver and respects a no-tax method", async () => {
  await configurePickup({ pickupCostMinor: 425, pickupCurrency: "USD", taxStatus: "none" });
  const selected = await op("tancommerceSetCheckoutShippingMethod", {
    token: owner,
    method: "POST",
    input: { shippingMethodId: "pickup" },
  });
  expect(selected.status).toBe(200);

  setAdjustments({ shipping: 425, discount: 0, tax: 0, shippingMethodId: "pickup" });
  const valid = await getQuote();
  expect(valid.status).toBe(200);
  expect(resolveAdjustment.mock.calls.at(-1)?.[0]).toMatchObject({
    shippingMethodId: "pickup",
    shippingMethodTaxStatus: "none",
  });

  setAdjustments({ shipping: 424, discount: 0, tax: 0, shippingMethodId: "pickup" });
  const wrongPickupCost = await getQuote();
  expect(wrongPickupCost.status).toBe(409);
  expect(await wrongPickupCost.json()).toMatchObject({
    error: { details: { reason: "SHIPPING_METHOD_UNAVAILABLE" } },
  });

  setAdjustments({ shipping: 425, discount: 0, tax: 1, shippingMethodId: "pickup" });
  const taxedNoTaxPickup = await getQuote();
  expect(taxedNoTaxPickup.status).toBe(409);
  expect(await taxedNoTaxPickup.json()).toMatchObject({
    error: { details: { reason: "SHIPPING_METHOD_TAX_INVALID" } },
  });
});

it("passes taxable pickup status to the trusted resolver", async () => {
  await configurePickup({ pickupCostMinor: 425, pickupCurrency: "USD" });
  const selected = await op("tancommerceSetCheckoutShippingMethod", {
    token: owner,
    method: "POST",
    input: { shippingMethodId: "pickup" },
  });
  expect(selected.status).toBe(200);

  setAdjustments({ shipping: 425, discount: 0, tax: 0, shippingMethodId: "pickup" });
  const quote = await getQuote();
  expect(quote.status).toBe(200);
  expect(resolveAdjustment.mock.calls.at(-1)?.[0]).toMatchObject({
    shippingMethodId: "pickup",
    shippingMethodTaxStatus: "taxable",
  });
});
