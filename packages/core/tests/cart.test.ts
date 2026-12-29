import { randomUUID } from "node:crypto";
import {
  commitDocument,
  getAs,
  getStorage,
  listAs,
  listPending,
  publicContext,
} from "@tanstack/cms-core/server";
import { expect, it, vi } from "vite-plus/test";
import { calculateCheckoutTax, loadShippingZoneCities } from "../src/index.ts";
import {
  confirmedCheckoutSchema,
  owner,
  otherShopper,
  guest,
  staff,
  context,
  variant,
  noAdjustments,
  op,
  setItem,
  quoteVersion,
  getQuoteVersion,
  confirm,
  writeVariant,
  setAdjustments,
  setCheckoutAdjustmentResolverEnabled,
  resolveAdjustment,
  stripeFixture,
  stripeCheckoutConfig,
  confirmShopper,
  start,
  checkoutEvent,
  webhookSecret,
  webhook,
  origin,
} from "./checkout-fixture.ts";

function quote(token: string) {
  return op("tancommerceGetCheckoutQuote", { token });
}

it("keeps real cart records private across shopper, guest, staff, and anonymous CMS requests", async () => {
  const added = await setItem(owner, "sand", 2);
  const ownerCart = {
    result: {
      currency: "USD",
      items: [
        { variantId: "sand", productId: "mug", quantity: 2, unitAmount: 2300, currency: "USD" },
      ],
    },
  };
  expect(added.status).toBe(200);
  expect(await added.json()).toEqual(ownerCart);
  const saved = await op("tancommerceGetCart", { token: owner });
  expect(await saved.json()).toEqual(ownerCart);
  expect(saved.headers.get("cache-control")).toContain("no-store");

  const stored = await listAs(context, { collection: "cart", populate: false });
  expect(stored.items).toHaveLength(1);
  const id = stored.items[0].id;
  expect(stored.items[0]?.doc).toMatchObject({ published: false, items: ownerCart.result.items });
  expect(await listPending()).toHaveLength(0);

  for (const token of [otherShopper, undefined, owner, staff]) {
    const found = await op("get", { token, mode: "edit", input: { collection: "cart", id } });
    expect(found.status).toBe(200);
    expect(await found.json()).toEqual({ result: null });
    const listed = await op("list", { token, mode: "edit", input: { collection: "cart" } });
    expect(listed.status).toBe(200);
    expect(await listed.json()).toMatchObject({ result: { items: [], total: 0 } });

    const rawSave = await op("save", {
      token,
      method: "POST",
      input: {
        collection: "cart",
        id,
        doc: { items: [], published: true },
        publish: true,
      },
    });
    expect(rawSave.status).toBe(token === staff ? 403 : 401);
  }

  const other = await op("tancommerceGetCart", { token: otherShopper });
  expect(await other.json()).toEqual({ result: { items: [], currency: null } });
  const impersonation = await op("tancommerceSetCartItem", {
    token: otherShopper,
    method: "POST",
    input: {
      cartId: id,
      ownerId: "shopper:first",
      variantId: "sand",
      quantity: 1,
      unitAmount: 1,
    },
  });
  expect(impersonation.status).toBe(400);
  expect((await setItem(otherShopper, "slate", 1)).status).toBe(200);
  expect((await setItem(guest, "sand", 1)).status).toBe(200);
  const guestCart = await op("tancommerceGetCart", { token: guest });
  expect(await guestCart.json()).toMatchObject({
    result: { items: [{ variantId: "sand", quantity: 1 }] },
  });

  for (const token of [undefined, randomUUID(), staff]) {
    expect((await op("tancommerceGetCart", { token })).status).toBe(401);
    expect((await setItem(token, "sand", 1)).status).toBe(401);
  }
  const readAgain = await op("tancommerceGetCart", { token: owner });
  expect(await readAgain.json()).toEqual(ownerCart);
  expect((await getAs(context, { collection: "cart", id, staged: false }))?.doc).toMatchObject({
    published: false,
    _revision: 1,
  });
  await expect(commitDocument("cart", id, { published: true, items: [] })).rejects.toThrow(
    "must remain unpublished",
  );
}, 20_000);

it("validates the catalog and applies concurrent quantity updates without losing an item", async () => {
  const crossOrigin = await op("tancommerceSetCartItem", {
    token: owner,
    method: "POST",
    requestOrigin: "https://another.example.test",
    input: { variantId: "sand", quantity: 1 },
  });
  expect(crossOrigin.status).toBe(403);
  expect((await setItem(owner, "sand", 5)).status).toBe(409);
  expect((await setItem(owner, "sand", -1)).status).toBe(400);
  expect((await setItem(owner, "draft", 1)).status).toBe(404);
  expect((await setItem(owner, "draft-parent", 1)).status).toBe(404);

  const writes = await Promise.all([setItem(owner, "sand", 1), setItem(owner, "slate", 2)]);
  expect(writes.map(({ status }) => status)).toEqual([200, 200]);
  expect((await setItem(owner, "eur", 1)).status).toBe(409);
  const result = await op("tancommerceGetCart", { token: owner });
  expect(await result.json()).toMatchObject({
    result: {
      items: expect.arrayContaining([
        expect.objectContaining({ variantId: "sand", quantity: 1 }),
        expect.objectContaining({ variantId: "slate", quantity: 2 }),
      ]),
    },
  });

  await writeVariant("sand", { published: false });
  expect((await setItem(owner, "sand", 0)).status).toBe(200);
  const empty = await setItem(owner, "slate", 0);
  expect(await empty.json()).toEqual({ result: { items: [], currency: null } });
}, 20_000);

it("allows an untracked on-backorder item through cart and checkout without changing inventory", async () => {
  await commitDocument("product", "mug", {
    title: "Mug",
    backorders: "notify",
    published: true,
  });
  await writeVariant("sand", {
    inventory: 0,
    trackInventory: false,
    stockStatus: "on_backorder",
    backorders: "inherit",
  });

  const added = await setItem(owner, "sand", 20);
  expect(added.status).toBe(200);
  const cartBody = await added.json();
  expect(cartBody).toMatchObject({
    result: { items: [{ variantId: "sand", quantity: 20 }] },
  });
  expect(cartBody).not.toMatchObject({
    result: { items: [{ backorderNotice: true }] },
  });
  expect(JSON.stringify(cartBody)).not.toContain("onBackorder");

  const reviewed = await quote(owner);
  expect(reviewed.status).toBe(200);
  const confirmed = await confirm(owner, quoteVersion(await reviewed.json()), randomUUID());
  expect(confirmed.status).toBe(200);
  const { id } = confirmedCheckoutSchema.parse(await confirmed.json()).result;
  expect((await getAs(context, { collection: "checkout_attempt", id }))?.doc).toMatchObject({
    quote: { items: [{ variantId: "sand", quantity: 20 }] },
    reservationState: "held",
  });
  expect((await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory).toBe(
    0,
  );
}, 20_000);

it("does not treat a manual on-backorder status as permission to oversell tracked stock", async () => {
  await writeVariant("sand", {
    inventory: 0,
    trackInventory: true,
    stockStatus: "on_backorder",
  });

  expect((await setItem(owner, "sand", 1)).status).toBe(409);
}, 20_000);

it("shows a shopper-safe notice for notify-policy quantities above current stock", async () => {
  await writeVariant("sand", {
    inventory: 1,
    trackInventory: true,
    backorders: "notify",
  });

  const added = await setItem(owner, "sand", 2);
  expect(added.status).toBe(200);
  const cartBody: unknown = await added.json();
  expect(cartBody).toMatchObject({
    result: { items: [{ variantId: "sand", quantity: 2, backorderNotice: true }] },
  });
  expect(JSON.stringify(cartBody)).not.toMatch(/inventory|backorders|notify/);

  const forged = await op("tancommerceSetCartItem", {
    token: owner,
    method: "POST",
    input: { variantId: "sand", quantity: 2, backorderNotice: true },
  });
  expect(forged.status).toBe(400);

  const saved = await getAs(context, {
    collection: "cart",
    id: (await listAs(context, { collection: "cart", populate: false })).items[0]?.id ?? "missing",
    staged: false,
  });
  expect(saved?.doc.items).toEqual([
    { variantId: "sand", productId: "mug", quantity: 2, unitAmount: 2300, currency: "USD" },
  ]);

  const reviewed = await quote(owner);
  expect(await reviewed.json()).toMatchObject({
    result: { items: [{ variantId: "sand", backorderNotice: true }] },
  });

  await writeVariant("sand", { inventory: 4, trackInventory: true, backorders: "notify" });
  const stocked = await op("tancommerceGetCart", { token: owner });
  expect(await stocked.json()).not.toMatchObject({
    result: { items: [{ backorderNotice: true }] },
  });

  await writeVariant("sand", { inventory: 1, trackInventory: true, backorders: "allow" });
  const quiet = await op("tancommerceGetCart", { token: owner });
  expect(await quiet.json()).not.toMatchObject({
    result: { items: [{ backorderNotice: true }] },
  });

  await writeVariant("sand", {
    inventory: 1,
    trackInventory: true,
    backorders: "notify",
    published: false,
  });
  const unpublished = await op("tancommerceGetCart", { token: owner });
  expect(await unpublished.json()).not.toMatchObject({
    result: { items: [{ backorderNotice: true }] },
  });
}, 20_000);

it("inherits a product backorder policy for variants that use the product default", async () => {
  await commitDocument("product", "mug", {
    title: "Mug",
    backorders: "notify",
    published: true,
  });
  await commitDocument("product_variant", "sand", {
    ...variant,
    sku: "SAND",
    inventory: 0,
    trackInventory: true,
    backorders: "inherit",
    published: true,
  });

  const added = await setItem(owner, "sand", 2);
  expect(added.status).toBe(200);
  const addedBody = await added.json();
  expect(addedBody).toMatchObject({
    result: { items: [{ variantId: "sand", quantity: 2, backorderNotice: true }] },
  });
  expect(JSON.stringify(addedBody)).not.toMatch(/inventory|backorders|notify/);

  const reviewed = await quote(owner);
  expect(reviewed.status).toBe(200);
  const reviewedBody = await reviewed.json();
  expect(reviewedBody).toMatchObject({
    result: { items: [{ variantId: "sand", backorderNotice: true }] },
  });
  const firstVersion = quoteVersion(reviewedBody);
  const confirmed = await confirm(owner, firstVersion, randomUUID());
  expect(confirmed.status).toBe(200);
  const { id } = confirmedCheckoutSchema.parse(await confirmed.json()).result;
  expect((await getAs(context, { collection: "checkout_attempt", id }))?.doc).toMatchObject({
    stockReservations: [
      { variantId: "sand", reservedQuantity: 0, backorderedQuantity: 2, backorders: "notify" },
    ],
  });

  expect((await setItem(otherShopper, "sand", 2)).status).toBe(200);
  const staleVersion = await getQuoteVersion(otherShopper);
  await commitDocument("product", "mug", {
    title: "Mug",
    productType: "simple",
    backorders: "allow",
    published: true,
  });
  expect((await confirm(otherShopper, staleVersion, randomUUID())).status).toBe(409);
  const secondVersion = await getQuoteVersion(otherShopper);
  expect(secondVersion).not.toBe(staleVersion);
  const quietCart = await op("tancommerceGetCart", { token: otherShopper });
  expect(await quietCart.json()).not.toMatchObject({
    result: { items: [{ backorderNotice: true }] },
  });
  const allowedConfirmation = await confirm(otherShopper, secondVersion, randomUUID());
  expect(allowedConfirmation.status).toBe(200);
  const allowedCheckoutId = confirmedCheckoutSchema.parse(await allowedConfirmation.json()).result
    .id;
  expect(
    (await getAs(context, { collection: "checkout_attempt", id: allowedCheckoutId }))?.doc,
  ).toMatchObject({
    stockReservations: [
      { variantId: "sand", reservedQuantity: 0, backorderedQuantity: 2, backorders: "allow" },
    ],
  });
}, 20_000);

it("lets an explicit variant policy override the product backorder default", async () => {
  await commitDocument("product", "mug", {
    title: "Mug",
    backorders: "notify",
    published: true,
  });
  await writeVariant("sand", { inventory: 0, trackInventory: true, backorders: "no" });

  expect((await setItem(owner, "sand", 1)).status).toBe(409);
}, 20_000);

it("uses the product no-backorder default for variants that inherit it", async () => {
  await commitDocument("product", "mug", {
    title: "Mug",
    backorders: "no",
    published: true,
  });
  await commitDocument("product_variant", "sand", {
    ...variant,
    sku: "SAND",
    inventory: 0,
    trackInventory: true,
    backorders: "inherit",
    published: true,
  });

  expect((await setItem(owner, "sand", 1)).status).toBe(409);
}, 20_000);

it("ignores a shopper-supplied backorder policy", async () => {
  await commitDocument("product", "mug", {
    title: "Mug",
    backorders: "no",
    published: true,
  });
  await commitDocument("product_variant", "sand", {
    ...variant,
    sku: "SAND",
    inventory: 0,
    trackInventory: true,
    backorders: "inherit",
    published: true,
  });

  const response = await op("tancommerceSetCartItem", {
    token: owner,
    method: "POST",
    input: { variantId: "sand", quantity: 1, backorders: "allow" },
  });
  expect(response.status).toBe(400);
}, 20_000);

it("includes other live checkout stock holds in backorder notices", async () => {
  await writeVariant("sand", { inventory: 4, trackInventory: true, backorders: "notify" });
  expect((await setItem(owner, "sand", 3)).status).toBe(200);
  expect(await (await op("tancommerceGetCart", { token: owner })).json()).not.toMatchObject({
    result: { items: [{ backorderNotice: true }] },
  });

  const firstQuote = await quote(owner);
  expect(firstQuote.status).toBe(200);
  const firstCheckout = await confirm(owner, quoteVersion(await firstQuote.json()), randomUUID());
  expect(firstCheckout.status).toBe(200);

  // A cart's own hold is already part of its checkout and must not be counted twice.
  expect(await (await op("tancommerceGetCart", { token: owner })).json()).not.toMatchObject({
    result: { items: [{ backorderNotice: true }] },
  });

  expect((await setItem(otherShopper, "sand", 2)).status).toBe(200);
  expect(await (await op("tancommerceGetCart", { token: otherShopper })).json()).toMatchObject({
    result: { items: [{ quantity: 2, backorderNotice: true }] },
  });
  const secondQuote = await quote(otherShopper);
  const secondQuoteBody = await secondQuote.json();
  expect(secondQuoteBody).toMatchObject({
    result: { items: [{ quantity: 2, backorderNotice: true }] },
  });
  const secondCheckout = await confirm(otherShopper, quoteVersion(secondQuoteBody), randomUUID());
  expect(secondCheckout.status).toBe(200);
  const secondId = confirmedCheckoutSchema.parse(await secondCheckout.json()).result.id;
  expect(
    (await getAs(context, { collection: "checkout_attempt", id: secondId }))?.doc.stockReservations,
  ).toMatchObject([{ variantId: "sand", reservedQuantity: 1, backorderedQuantity: 1 }]);

  const firstId = confirmedCheckoutSchema.parse(await firstCheckout.json()).result.id;
  const firstAttempt = await getAs(context, { collection: "checkout_attempt", id: firstId });
  if (!firstAttempt) {
    throw new Error("The held checkout reservation was not persisted.");
  }
  expect(firstAttempt.doc).toMatchObject({ reservationState: "held" });
  const firstAttemptRevision = firstAttempt.doc._revision;
  if (typeof firstAttemptRevision !== "number") {
    throw new Error("The held checkout reservation has no revision.");
  }
  await commitDocument(
    "checkout_attempt",
    firstId,
    { ...firstAttempt.doc, reservationState: "released" },
    {
      actor: "tancommerce-test",
      expectedRevision: firstAttemptRevision,
      expectedPendingVersion: 0,
      ctx: context,
    },
  );
  expect(await (await op("tancommerceGetCart", { token: otherShopper })).json()).not.toMatchObject({
    result: { items: [{ backorderNotice: true }] },
  });
}, 20_000);

it("keeps cart item order when quantities change and appends a removed item when re-added", async () => {
  expect((await setItem(owner, "sand", 1)).status).toBe(200);
  expect((await setItem(owner, "slate", 1)).status).toBe(200);
  const updated = await setItem(owner, "sand", 2);
  expect(updated.status).toBe(200);
  expect(await updated.json()).toMatchObject({
    result: {
      items: [
        { variantId: "sand", quantity: 2 },
        { variantId: "slate", quantity: 1 },
      ],
    },
  });
  const read = await op("tancommerceGetCart", { token: owner });
  expect(await read.json()).toMatchObject({
    result: {
      items: [
        { variantId: "sand", quantity: 2 },
        { variantId: "slate", quantity: 1 },
      ],
    },
  });
  expect((await setItem(owner, "sand", 0)).status).toBe(200);
  const readded = await setItem(owner, "sand", 1);
  expect(await readded.json()).toMatchObject({
    result: { items: [{ variantId: "slate" }, { variantId: "sand" }] },
  });
}, 20_000);

it("stores a private checkout destination, passes it to host pricing, and invalidates old quotes", async () => {
  await setItem(owner, "sand", 1);
  const original = await (await quote(owner)).json();
  const destination = {
    country: "US",
    region: "CA",
    postcode: "94103",
    city: "San Francisco",
  };
  const billingDestination = { country: "CA", region: "ON", postcode: "M5V 2T6", city: "Toronto" };
  const updated = await op("tancommerceSetCheckoutDestination", {
    token: owner,
    method: "POST",
    input: { destination: { ...destination, country: " us ", postcode: " 94103 " } },
  });

  expect(updated.status).toBe(200);
  expect(await updated.json()).toMatchObject({ result: { checkoutDestination: destination } });
  const billingUpdated = await op("tancommerceSetCheckoutBillingDestination", {
    token: owner,
    method: "POST",
    input: { destination: { ...billingDestination, country: " ca " } },
  });
  expect(billingUpdated.status).toBe(200);
  expect(await billingUpdated.json()).toMatchObject({
    result: { checkoutDestination: destination, billingDestination },
  });
  const saved = await op("tancommerceGetCart", { token: owner });
  expect(await saved.json()).toMatchObject({
    result: { checkoutDestination: destination, billingDestination },
  });
  const cartRecord = (await listAs(context, { collection: "cart", populate: false })).items[0];
  expect(cartRecord?.doc).toMatchObject({
    published: false,
    checkoutDestination: destination,
    billingDestination,
  });

  const reviewed = await (await quote(owner)).json();
  const destinationQuoteVersion = quoteVersion(reviewed);
  expect(resolveAdjustment).toHaveBeenLastCalledWith(
    expect.objectContaining({ checkoutDestination: destination, billingDestination }),
  );
  expect(quoteVersion(reviewed)).not.toBe(quoteVersion(original));
  expect(JSON.stringify(reviewed)).not.toContain("San Francisco");
  expect(JSON.stringify(reviewed)).not.toContain("Toronto");

  const unchanged = await op("tancommerceSetCheckoutDestination", {
    token: owner,
    method: "POST",
    input: { destination },
  });
  expect(unchanged.status).toBe(200);
  expect(await unchanged.json()).toMatchObject({
    result: { checkoutDestination: destination, billingDestination },
  });
  expect(quoteVersion(await (await quote(owner)).json())).toBe(destinationQuoteVersion);

  const forged = await op("tancommerceSetCheckoutDestination", {
    token: owner,
    method: "POST",
    input: { destination: { ...destination, rateBps: 10_000 } },
  });
  expect(forged.status).toBe(400);
  const invalidCountry = await op("tancommerceSetCheckoutDestination", {
    token: owner,
    method: "POST",
    input: { destination: { ...destination, country: "USA" } },
  });
  expect(invalidCountry.status).toBe(400);

  const stale = await confirm(owner, quoteVersion(original), randomUUID());
  expect(stale.status).toBe(409);
  expect(await stale.json()).toMatchObject({
    error: { details: { reason: "QUOTE_CHANGED" } },
  });
  expect((await listAs(context, { collection: "checkout_attempt" })).items).toHaveLength(0);

  expect((await setItem(owner, "sand", 2)).status).toBe(200);
  expect(await (await op("tancommerceGetCart", { token: owner })).json()).toMatchObject({
    result: { checkoutDestination: destination, billingDestination },
  });
  const beforeClear = quoteVersion(await (await quote(owner)).json());
  const cleared = await op("tancommerceSetCheckoutDestination", {
    token: owner,
    method: "POST",
    input: { destination: null },
  });
  expect(cleared.status).toBe(200);
  expect(await cleared.json()).not.toMatchObject({ result: { checkoutDestination: destination } });
  const afterClear = await (await quote(owner)).json();
  expect(quoteVersion(afterClear)).not.toBe(beforeClear);
  expect(resolveAdjustment.mock.calls.at(-1)?.[0]).not.toHaveProperty("checkoutDestination");
  expect(resolveAdjustment.mock.calls.at(-1)?.[0]).toHaveProperty(
    "billingDestination",
    billingDestination,
  );

  const other = await op("tancommerceGetCart", { token: otherShopper });
  const otherCart = await other.json();
  expect(otherCart).not.toMatchObject({ result: { checkoutDestination: destination } });
  expect(otherCart).not.toMatchObject({ result: { billingDestination } });
  const invalidBilling = await op("tancommerceSetCheckoutBillingDestination", {
    token: owner,
    method: "POST",
    input: { destination: { ...billingDestination, country: "CAN" } },
  });
  expect(invalidBilling.status).toBe(400);
  expect(
    (
      await op("tancommerceSetCheckoutBillingDestination", {
        input: { destination: billingDestination },
        method: "POST",
      })
    ).status,
  ).toBe(401);
}, 20_000);

it("includes server adjustment policy revisions in quote versions without returning them", async () => {
  await setItem(owner, "sand", 1);
  setAdjustments({ ...noAdjustments, adjustmentVersion: "private-policy-revision-1" });
  const first = await (await quote(owner)).json();

  setAdjustments({ ...noAdjustments, adjustmentVersion: "private-policy-revision-2" });
  const second = await (await quote(owner)).json();

  expect(quoteVersion(second)).not.toBe(quoteVersion(first));
  expect(JSON.stringify(first)).not.toContain("private-policy-revision");
  expect(JSON.stringify(second)).not.toContain("private-policy-revision");
}, 20_000);

it("revalidates an owner-scoped shipping choice and its server-side offer revision", async () => {
  expect((await setItem(owner, "sand", 1)).status).toBe(200);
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
    order: 0,
    flatRateAmountMinor: 850,
    flatRateCurrency: "USD",
    enabled: true,
    published: false,
  });
  const destination = await op("tancommerceSetCheckoutDestination", {
    token: owner,
    method: "POST",
    input: { destination: { country: "US" } },
  });
  expect(destination.status).toBe(200);

  const selected = await op("tancommerceSetCheckoutShippingMethod", {
    token: owner,
    method: "POST",
    input: { shippingMethodId: "standard" },
  });
  expect(selected.status).toBe(200);
  expect(await selected.json()).toMatchObject({ result: { shippingMethodId: "standard" } });
  const billingDestination = { country: "CA", region: "ON" };
  const billing = await op("tancommerceSetCheckoutBillingDestination", {
    token: owner,
    method: "POST",
    input: { destination: billingDestination },
  });
  expect(billing.status).toBe(200);
  expect(await billing.json()).toMatchObject({
    result: {
      billingDestination,
      checkoutDestination: { country: "US" },
      shippingMethodId: "standard",
    },
  });
  expect(await (await op("tancommerceGetCart", { token: otherShopper })).json()).not.toMatchObject({
    result: { shippingMethodId: "standard" },
  });

  const expectedAdjustments = {
    shipping: 850,
    discount: 0,
    tax: 0,
    shippingMethodId: "standard",
  };
  setAdjustments({ ...expectedAdjustments, adjustmentVersion: "delivery-offer-1" });
  const review = await (await quote(owner)).json();
  expect(review).toMatchObject({ result: { adjustments: expectedAdjustments } });
  expect(resolveAdjustment).toHaveBeenLastCalledWith(
    expect.objectContaining({ shippingMethodId: "standard", billingDestination }),
  );

  setAdjustments({ ...expectedAdjustments, adjustmentVersion: "delivery-offer-2" });
  const stale = await confirm(owner, quoteVersion(review), randomUUID());
  expect(stale.status).toBe(409);
  expect(await stale.json()).toMatchObject({ error: { details: { reason: "QUOTE_CHANGED" } } });

  const replacement = await getQuoteVersion(owner);
  setAdjustments(null);
  const unavailable = await confirm(owner, replacement, randomUUID());
  expect(unavailable.status).toBe(409);
  expect((await listAs(context, { collection: "checkout_attempt" })).items).toHaveLength(0);

  const changedDestination = await op("tancommerceSetCheckoutDestination", {
    token: owner,
    method: "POST",
    input: { destination: { country: "CA" } },
  });
  expect(changedDestination.status).toBe(200);
  const changedCart = await (await op("tancommerceGetCart", { token: owner })).json();
  expect(changedCart).not.toMatchObject({
    result: { shippingMethodId: "standard" },
  });
  expect(changedCart).toMatchObject({ result: { billingDestination } });
}, 20_000);

it("prices a selected flat rate from server configuration when no host resolver is configured", async () => {
  expect((await setItem(owner, "sand", 1)).status).toBe(200);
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
  await op("tancommerceSetCheckoutDestination", {
    token: owner,
    method: "POST",
    input: { destination: { country: "US", city: "Albany", region: "NY", postcode: "12207" } },
  });

  const clientPrice = await op("tancommerceSetCheckoutShippingMethod", {
    token: owner,
    method: "POST",
    input: { shippingMethodId: "standard", amount: 1 },
  });
  expect(clientPrice.status).toBe(400);

  const selected = await op("tancommerceSetCheckoutShippingMethod", {
    token: owner,
    method: "POST",
    input: { shippingMethodId: "standard" },
  });
  expect(selected.status).toBe(200);
  setCheckoutAdjustmentResolverEnabled(false);

  const reviewResponse = await quote(owner);
  expect(reviewResponse.status).toBe(200);
  const review = await reviewResponse.json();
  expect(review).toMatchObject({
    result: {
      adjustments: { shipping: 850, shippingMethodId: "standard" },
      payableAmount: 3150,
    },
  });

  expect(review).toHaveProperty("result.acceptsShippingStreet", true);
  const shippingStreet = { line1: "12 Test Street", line2: "Unit 2" };
  const input = { quoteVersion: quoteVersion(review), requestId: randomUUID(), shippingStreet };
  const submit = (value: typeof input) =>
    op("tancommerceConfirmCheckout", { token: owner, method: "POST", input: value });
  const confirmed = await submit(input);
  expect(confirmed.status).toBe(200);
  const confirmation = await confirmed.json();
  expect(confirmation).toMatchObject({
    result: { adjustments: { shipping: 850, shippingMethodId: "standard" }, payableAmount: 3150 },
  });
  const { id } = confirmedCheckoutSchema.parse(confirmation).result;
  expect(confirmation).not.toHaveProperty("result.shippingDestination");
  const attempt = await getAs(context, { collection: "checkout_attempt", id });
  expect(attempt?.doc.shippingDestination).toEqual({
    country: "US",
    city: "Albany",
    region: "NY",
    postcode: "12207",
  });
  expect(attempt?.doc.shippingStreet).toEqual(shippingStreet);
  expect(confirmation).not.toHaveProperty("result.shippingStreet");
  expect(await (await submit(input)).json()).toEqual(confirmation);
  const changed = await submit({
    ...input,
    shippingStreet: { ...shippingStreet, line1: "14 Test Street" },
  });
  expect(changed.status).toBe(409);
  expect(await changed.json()).toMatchObject({
    error: { details: { reason: "REQUEST_ID_REUSED" } },
  });
}, 20_000);

it("prices configured shipping classes per class or per order from current catalog data", async () => {
  await commitDocument("shipping_class", "small", {
    name: "Small",
    slug: "small",
    published: false,
  });
  await commitDocument("shipping_class", "heavy", {
    name: "Heavy",
    slug: "heavy",
    published: false,
  });
  await commitDocument("product", "mug", {
    title: "Mug",
    shippingClass: "heavy",
    published: true,
  });
  await commitDocument("product", "plain", { title: "Plain product", published: true });
  await commitDocument("product", "digital", {
    title: "Digital product",
    productType: "digital",
    shippingClass: "heavy",
    published: true,
  });
  await writeVariant("sand", { shippingClass: "small" });
  await writeVariant("plain", { product: "plain" });
  await writeVariant("digital", { product: "digital" });
  expect((await setItem(owner, "sand", 1)).status).toBe(200);
  expect((await setItem(owner, "slate", 1)).status).toBe(200);
  expect((await setItem(owner, "plain", 1)).status).toBe(200);
  expect((await setItem(owner, "digital", 1)).status).toBe(200);

  await commitDocument("shipping_zone", "united-states", {
    name: "United States",
    order: 0,
    locations: [{ type: "country", countryCode: "US" }],
    postcodes: [],
    published: false,
  });
  const method = {
    name: "Class-aware delivery",
    zone: "united-states",
    type: "flat",
    order: 0,
    flatRateAmountMinor: 500,
    flatRateNoClassAmountMinor: 200,
    flatRateClassCalculation: "class",
    flatRateClassCosts: [
      { shippingClassId: "small", amountMinor: 100 },
      { shippingClassId: "heavy", amountMinor: 1000 },
    ],
    flatRateCurrency: "USD",
    enabled: true,
    published: false,
  };
  await commitDocument("shipping_method", "class-rate", method);
  await op("tancommerceSetCheckoutDestination", {
    token: owner,
    method: "POST",
    input: { destination: { country: "US" } },
  });
  setCheckoutAdjustmentResolverEnabled(false);

  const available = await (await quote(owner)).json();
  expect(available).toMatchObject({
    result: {
      shippingMethodRequired: true,
      shippingMethods: [
        { id: "class-rate", name: "Class-aware delivery", amount: 1800, currency: "USD" },
      ],
    },
  });
  expect(JSON.stringify(available)).not.toContain("taxStatus");

  const selected = await op("tancommerceSetCheckoutShippingMethod", {
    token: owner,
    method: "POST",
    input: { shippingMethodId: "class-rate" },
  });
  expect(selected.status).toBe(200);
  const perClass = await (await quote(owner)).json();
  expect(perClass).toMatchObject({
    result: { adjustments: { shipping: 1800 }, payableAmount: 11_000 },
  });

  await commitDocument("shipping_method", "class-rate", {
    ...method,
    flatRateClassCalculation: "order",
  });
  const perOrder = await (await quote(owner)).json();
  expect(perOrder).toMatchObject({
    result: {
      shippingMethods: [
        { id: "class-rate", name: "Class-aware delivery", amount: 1500, currency: "USD" },
      ],
      adjustments: { shipping: 1500 },
      payableAmount: 10_700,
    },
  });

  setCheckoutAdjustmentResolverEnabled(true);
  setAdjustments({ shipping: 1499, discount: 0, tax: 0, shippingMethodId: "class-rate" });
  const invalidHostRate = await quote(owner);
  expect(invalidHostRate.status).toBe(409);
  expect(await invalidHostRate.json()).toMatchObject({
    error: { details: { reason: "SHIPPING_METHOD_UNAVAILABLE" } },
  });

  setCheckoutAdjustmentResolverEnabled(false);
  await (await getStorage()).deleteDocument("shipping_class", "heavy");
  const missingClass = await quote(owner);
  expect(missingClass.status).toBe(409);
  expect(await missingClass.json()).toMatchObject({
    error: { details: { reason: "SHIPPING_METHOD_UNAVAILABLE" } },
  });
}, 20_000);

it("quotes quantity flat-rate formulas from the server and revalidates a changed rate", async () => {
  expect((await setItem(owner, "sand", 2)).status).toBe(200);
  await commitDocument("shipping_zone", "united-states", {
    name: "United States",
    order: 0,
    locations: [{ type: "country", countryCode: "US" }],
    postcodes: [],
    published: false,
  });
  const method = {
    name: "Quantity rate",
    zone: "united-states",
    type: "flat",
    flatRateAmountMinor: 0,
    flatRateCostExpression: "10 + (2 * [qty])",
    flatRateCurrency: "USD",
    enabled: true,
    published: false,
  };
  await commitDocument("shipping_method", "quantity-rate", method);
  await op("tancommerceSetCheckoutDestination", {
    token: owner,
    method: "POST",
    input: { destination: { country: "US" } },
  });
  setCheckoutAdjustmentResolverEnabled(false);

  const available = await (await quote(owner)).json();
  expect(available).toMatchObject({
    result: {
      shippingMethods: [{ id: "quantity-rate", amount: 1400, currency: "USD" }],
    },
  });

  expect(
    (
      await op("tancommerceSetCheckoutShippingMethod", {
        token: owner,
        method: "POST",
        input: { shippingMethodId: "quantity-rate" },
      })
    ).status,
  ).toBe(200);
  const selectedRate = await (await quote(owner)).json();
  expect(selectedRate).toMatchObject({
    result: {
      adjustments: { shipping: 1400, shippingMethodId: "quantity-rate" },
      payableAmount: 6000,
    },
  });

  const staleVersion = quoteVersion(selectedRate);
  await commitDocument("shipping_method", "quantity-rate", {
    ...method,
    flatRateCostExpression: "10 + (3 * [qty])",
  });
  const staleConfirmation = await confirm(owner, staleVersion, randomUUID());
  expect(staleConfirmation.status).toBe(409);
  expect(await staleConfirmation.json()).toMatchObject({
    error: { details: { reason: "QUOTE_CHANGED" } },
  });
  expect(await (await quote(owner)).json()).toMatchObject({
    result: { adjustments: { shipping: 1600 }, payableAmount: 6200 },
  });
}, 20_000);

it("accepts a flat-rate weight formula when its store currency is explicit", async () => {
  await commitDocument("shipping_zone", "united-states", {
    name: "United States",
    order: 0,
    locations: [],
    postcodes: [],
    published: false,
  });
  await commitDocument("shipping_method", "weight-rate", {
    name: "Weight rate",
    zone: "united-states",
    type: "flat",
    flatRateAmountMinor: 0,
    flatRateCostExpression: "2 * [weight]",
    flatRateCurrency: "USD",
    enabled: true,
    published: false,
  });
  await expect(
    getAs(context, { collection: "shipping_method", id: "weight-rate" }),
  ).resolves.toMatchObject({
    doc: { flatRateCostExpression: "2 * [weight]", flatRateCurrency: "USD" },
  });
});

it("bases percentage shipping fees on the coupon-discounted shippable line total", async () => {
  expect((await setItem(owner, "sand", 1)).status).toBe(200);
  await commitDocument("coupon", "shipping-ten-percent", {
    code: "SHIP10",
    status: "active",
    discountType: "percent",
    amount: 1000,
    currency: "USD",
    published: false,
  });
  expect(
    (
      await op("tancommerceApplyCoupon", {
        token: owner,
        method: "POST",
        input: { code: "SHIP10" },
      })
    ).status,
  ).toBe(200);
  await commitDocument("shipping_zone", "united-states", {
    name: "United States",
    order: 0,
    locations: [{ type: "country", countryCode: "US" }],
    postcodes: [],
    published: false,
  });
  await commitDocument("shipping_method", "percentage-rate", {
    name: "Percentage rate",
    zone: "united-states",
    type: "flat",
    flatRateAmountMinor: 0,
    flatRateCostExpression: '[fee percent="10"]',
    flatRateCurrency: "USD",
    enabled: true,
    published: false,
  });
  await op("tancommerceSetCheckoutDestination", {
    token: owner,
    method: "POST",
    input: { destination: { country: "US" } },
  });
  setCheckoutAdjustmentResolverEnabled(false);

  const review = await (await quote(owner)).json();
  expect(review).toMatchObject({
    result: {
      subtotal: 2300,
      coupon: { discount: 230, lineDiscounts: [{ variantId: "sand", amount: 230 }] },
      shippingMethods: [{ id: "percentage-rate", amount: 207, currency: "USD" }],
    },
  });
}, 20_000);

it("keeps quantity formulas available and marks cost formulas unsupported for unallocated host discounts", async () => {
  expect((await setItem(owner, "sand", 1)).status).toBe(200);
  await commitDocument("shipping_zone", "united-states", {
    name: "United States",
    order: 0,
    locations: [{ type: "country", countryCode: "US" }],
    postcodes: [],
    published: false,
  });
  for (const [id, expression] of [
    ["cost-rate", "[cost] * 0.1"],
    ["quantity-rate", "2 * [qty]"],
  ] as const) {
    await commitDocument("shipping_method", id, {
      name: id,
      zone: "united-states",
      type: "flat",
      flatRateAmountMinor: 0,
      flatRateCostExpression: expression,
      flatRateCurrency: "USD",
      enabled: true,
      published: false,
    });
  }
  await op("tancommerceSetCheckoutDestination", {
    token: owner,
    method: "POST",
    input: { destination: { country: "US" } },
  });
  setAdjustments({ shipping: 0, discount: 100, tax: 0 });

  const review = await (await quote(owner)).json();
  expect(review).toMatchObject({
    result: {
      shippingMethodRequired: true,
      shippingMethods: [{ id: "quantity-rate", amount: 200, currency: "USD" }],
      unsupportedShippingMethodCount: 1,
    },
  });
}, 20_000);

it("fails closed and lets the owner clear a saved choice when host pricing stops resolving it", async () => {
  expect((await setItem(owner, "sand", 1)).status).toBe(200);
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
  await op("tancommerceSetCheckoutDestination", {
    token: owner,
    method: "POST",
    input: { destination: { country: "US" } },
  });
  const selected = await op("tancommerceSetCheckoutShippingMethod", {
    token: owner,
    method: "POST",
    input: { shippingMethodId: "standard" },
  });
  expect(selected.status).toBe(200);

  setAdjustments(null);
  const unavailable = await quote(owner);
  expect(unavailable.status).toBe(409);
  expect(await unavailable.json()).toMatchObject({
    error: { details: { reason: "SHIPPING_METHOD_UNAVAILABLE" } },
  });

  setAdjustments(noAdjustments);
  const cleared = await op("tancommerceSetCheckoutShippingMethod", {
    token: owner,
    method: "POST",
    input: { shippingMethodId: null },
  });
  expect(cleared.status).toBe(200);
  expect(await (await quote(owner)).json()).toMatchObject({
    result: { shippingMethodRequired: true },
  });
}, 20_000);

it("rejects a method outside the destination zone and blocks confirmation until one is selected", async () => {
  expect((await setItem(owner, "sand", 1)).status).toBe(200);
  for (const [id, country] of [
    ["united-states", "US"],
    ["canada", "CA"],
  ] as const) {
    await commitDocument("shipping_zone", id, {
      name: id,
      order: 0,
      locations: [{ type: "country", countryCode: country }],
      postcodes: [],
      published: false,
    });
  }
  for (const [id, zone] of [
    ["standard", "united-states"],
    ["canada-post", "canada"],
  ] as const) {
    await commitDocument("shipping_method", id, {
      name: id,
      zone,
      type: "flat",
      flatRateAmountMinor: 500,
      flatRateCurrency: "USD",
      enabled: true,
      published: false,
    });
  }
  await op("tancommerceSetCheckoutDestination", {
    token: owner,
    method: "POST",
    input: { destination: { country: "US" } },
  });

  setAdjustments({ shipping: 500, discount: 0, tax: 0, shippingMethodId: "standard" });
  const review = await (await quote(owner)).json();
  expect(review).toMatchObject({ result: { shippingMethodRequired: true } });
  const noSelection = await confirm(owner, quoteVersion(review), randomUUID());
  expect(noSelection.status).toBe(409);
  expect(await noSelection.json()).toMatchObject({
    error: { details: { reason: "SHIPPING_METHOD_REQUIRED" } },
  });
  expect((await listAs(context, { collection: "checkout_attempt" })).items).toHaveLength(0);

  const wrongZone = await op("tancommerceSetCheckoutShippingMethod", {
    token: owner,
    method: "POST",
    input: { shippingMethodId: "canada-post" },
  });
  expect(wrongZone.status).toBe(409);
  expect(await wrongZone.json()).toMatchObject({
    error: { details: { reason: "SHIPPING_METHOD_UNAVAILABLE" } },
  });
  expect(await (await op("tancommerceGetCart", { token: owner })).json()).not.toMatchObject({
    result: { shippingMethodId: "canada-post" },
  });
}, 20_000);

it("quotes current catalog prices for the verified shopper without changing their cart", async () => {
  expect((await setItem(owner, "sand", 2)).status).toBe(200);
  expect((await setItem(owner, "slate", 1)).status).toBe(200);

  const original = await (await quote(owner)).json();
  const cart = await (await op("tancommerceGetCart", { token: owner })).json();
  await writeVariant("sand", { priceCents: 3100 });

  const updated = await quote(owner);
  expect(updated.status).toBe(200);
  expect(updated.headers.get("cache-control")).toContain("no-store");
  const body = await updated.json();
  expect(body).toEqual({
    result: {
      version: expect.any(String),
      currency: "USD",
      items: [
        {
          variantId: "sand",
          productId: "mug",
          quantity: 2,
          unitAmount: 3100,
          currency: "USD",
          lineSubtotal: 6200,
        },
        {
          variantId: "slate",
          productId: "mug",
          quantity: 1,
          unitAmount: 2300,
          currency: "USD",
          lineSubtotal: 2300,
        },
      ],
      subtotal: 8500,
      adjustments: noAdjustments,
      payableAmount: 8500,
      shippingRequired: true,
      priceChanges: [
        {
          variantId: "sand",
          previous: { unitAmount: 2300, currency: "USD" },
          current: { unitAmount: 3100, currency: "USD" },
        },
      ],
    },
  });
  expect(quoteVersion(body)).not.toBe(quoteVersion(original));
  expect(await (await quote(owner)).json()).toEqual(body);
  expect(await (await op("tancommerceGetCart", { token: owner })).json()).toEqual(cart);

  expect((await quote(otherShopper)).status).toBe(409);
  expect((await setItem(otherShopper, "sand", 2)).status).toBe(200);
  expect((await setItem(otherShopper, "slate", 1)).status).toBe(200);
  const other = await (await quote(otherShopper)).json();
  expect(other).toMatchObject({ result: { subtotal: 8500, priceChanges: [] } });
  expect(quoteVersion(other)).not.toBe(quoteVersion(body));

  for (const token of [undefined, staff]) {
    expect((await op("tancommerceGetCheckoutQuote", { token })).status).toBe(401);
  }
  const tampered = await op("tancommerceGetCheckoutQuote", {
    token: otherShopper,
    input: { ownerId: "shopper:first", subtotal: 1, currency: "EUR" },
  });
  expect(tampered.status).toBe(400);

  expect((await setItem(owner, "sand", 1)).status).toBe(200);
  const changedCart = await (await quote(owner)).json();
  expect(quoteVersion(changedCart)).not.toBe(quoteVersion(body));
  expect(changedCart).toMatchObject({ result: { subtotal: 5400 } });
}, 20_000);

it("passes private server-derived product tax metadata to adjustments and binds it to the quote", async () => {
  const forgedCartItem = await op("tancommerceSetCartItem", {
    token: owner,
    method: "POST",
    input: {
      variantId: "sand",
      quantity: 1,
      taxStatus: "none",
      taxClass: "standard",
    },
  });
  expect(forgedCartItem.status).toBe(400);

  expect((await setItem(owner, "sand", 1)).status).toBe(200);
  const reviewed = await (await quote(owner)).json();
  expect(resolveAdjustment).toHaveBeenLastCalledWith(
    expect.objectContaining({
      items: [expect.objectContaining({ taxStatus: "taxable", taxClass: "" })],
    }),
  );
  expect(JSON.stringify(reviewed)).not.toContain('"taxStatus"');
  expect(JSON.stringify(reviewed)).not.toContain('"taxClass"');

  const publicProduct = await getAs(publicContext(), { collection: "product", id: "mug" });
  expect(publicProduct?.doc).not.toHaveProperty("taxStatus");
  expect(publicProduct?.doc).not.toHaveProperty("taxClass");
  const cartRecords = await listAs(context, { collection: "cart", populate: false });
  expect(JSON.stringify(cartRecords.items[0]?.doc.items)).not.toMatch(/taxStatus|taxClass/);

  await commitDocument("tax_class", "reduced-rate", {
    name: "Reduced rate",
    slug: "reduced-rate",
    published: true,
  });
  await commitDocument("product", "mug", {
    title: "Mug",
    published: true,
    taxStatus: "shipping",
    taxClass: "reduced-rate",
  });
  const changedQuote = await (await quote(owner)).json();
  expect(resolveAdjustment).toHaveBeenLastCalledWith(
    expect.objectContaining({
      items: [expect.objectContaining({ taxStatus: "shipping", taxClass: "reduced-rate" })],
    }),
  );
  expect(JSON.stringify(changedQuote)).not.toContain('"taxStatus"');
  expect(JSON.stringify(changedQuote)).not.toContain('"taxClass"');
  expect(quoteVersion(changedQuote)).not.toBe(quoteVersion(reviewed));

  const staleConfirmation = await confirm(owner, quoteVersion(reviewed), randomUUID());
  expect(staleConfirmation.status).toBe(409);
  expect(await staleConfirmation.json()).toMatchObject({
    error: { details: { reason: "QUOTE_CHANGED" } },
  });
  expect((await listAs(context, { collection: "checkout_attempt" })).items).toHaveLength(0);
}, 20_000);

it("validates and stores line and shipping tax breakdowns with the checkout quote", async () => {
  await setItem(owner, "sand", 1);
  const taxBreakdown = {
    lines: [
      {
        variantId: "sand",
        taxClass: "",
        amount: 2300,
        netAmount: 2300,
        taxes: [{ rateId: "standard-us", amount: 230 }],
        taxAmount: 230,
        grossAmount: 2530,
      },
    ],
    shipping: {
      taxClass: null,
      amount: 0,
      netAmount: 0,
      taxes: [],
      taxAmount: 0,
      grossAmount: 0,
    },
    taxAmount: 230,
  };
  setAdjustments({ shipping: 0, discount: 0, tax: 230, taxBreakdown });

  const reviewed = await (await quote(owner)).json();
  expect(reviewed).toMatchObject({
    result: {
      adjustments: { taxBreakdown },
      payableAmount: 2530,
    },
  });

  const confirmed = await confirm(owner, quoteVersion(reviewed), randomUUID());
  expect(confirmed.status).toBe(200);
  const checkoutId = confirmedCheckoutSchema.parse(await confirmed.json()).result.id;
  const attempt = await getAs(context, { collection: "checkout_attempt", id: checkoutId });
  expect(attempt?.doc).toMatchObject({
    quote: { adjustments: { tax: 230, taxBreakdown } },
  });
}, 20_000);

it("uses destination gross for an inclusive coupon checkout without charging the coupon twice", async () => {
  expect((await setItem(owner, "sand", 1)).status).toBe(200);
  await commitDocument("coupon", "inclusive-ten-percent", {
    code: "INCLUSIVE10",
    status: "active",
    discountType: "percent",
    amount: 1000,
    currency: "USD",
    published: false,
  });
  expect(
    (
      await op("tancommerceApplyCoupon", {
        token: owner,
        method: "POST",
        input: { code: "INCLUSIVE10" },
      })
    ).status,
  ).toBe(200);
  resolveAdjustment.mockImplementation(async (input) => {
    const coupon = input.coupons?.[0] ?? input.coupon;
    const breakdown = calculateCheckoutTax({
      items: input.items,
      ...(coupon ? { coupon } : null),
      taxClassSlugs: [],
      rates: [
        { id: "uk-standard", country: "GB", priority: 1, rateBps: 2000 },
        { id: "fr-standard", country: "FR", priority: 1, rateBps: 1900 },
      ],
      baseDestination: { country: "GB" },
      destination: { country: "FR" },
      priceBasis: "inclusive",
      shipping: { amount: 0, taxClass: { mode: "none" } },
    });
    return { shipping: 0, discount: 0, tax: breakdown.taxAmount, taxBreakdown: breakdown };
  });

  const response = await quote(owner);
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    result: {
      subtotal: 2300,
      coupon: { discount: 230 },
      adjustments: {
        discount: 230,
        tax: 328,
        taxBreakdown: {
          lines: [
            {
              amount: 2070,
              baseTaxAmount: 345,
              netAmount: 1725,
              taxAmount: 328,
              grossAmount: 2053,
            },
          ],
        },
      },
      payableAmount: 2053,
    },
  });
}, 20_000);

it("rejects tax breakdown totals or cart lines that do not match checkout pricing", async () => {
  await setItem(owner, "sand", 1);
  const taxBreakdown = {
    lines: [
      {
        variantId: "sand",
        taxClass: "",
        amount: 2300,
        netAmount: 2300,
        taxes: [{ rateId: "standard-us", amount: 230 }],
        taxAmount: 230,
        grossAmount: 2530,
      },
    ],
    shipping: {
      taxClass: null,
      amount: 0,
      netAmount: 0,
      taxes: [],
      taxAmount: 0,
      grossAmount: 0,
    },
    taxAmount: 230,
  };

  setAdjustments({ shipping: 0, discount: 0, tax: 229, taxBreakdown });
  const wrongTotal = await quote(owner);
  expect(wrongTotal.status).toBe(409);
  expect(await wrongTotal.json()).toMatchObject({
    error: { details: { reason: "TAX_BREAKDOWN_INVALID" } },
  });

  setAdjustments({
    shipping: 0,
    discount: 0,
    tax: 230,
    taxBreakdown: {
      ...taxBreakdown,
      lines: [{ ...taxBreakdown.lines[0], variantId: "other-line" }],
    },
  });
  const wrongLine = await quote(owner);
  expect(wrongLine.status).toBe(409);
  expect(await wrongLine.json()).toMatchObject({
    error: { details: { reason: "TAX_BREAKDOWN_INVALID" } },
  });
}, 20_000);

it("refuses to quote withdrawn catalog items, depleted stock or incompatible amounts", async () => {
  expect((await setItem(owner, "sand", 2)).status).toBe(200);
  expect((await setItem(owner, "slate", 1)).status).toBe(200);

  await writeVariant("sand", { currency: "EUR" });
  expect((await quote(owner)).status).toBe(409);
  await writeVariant("slate", { currency: "EUR" });
  const repriced = await quote(owner);
  expect(repriced.status).toBe(200);
  expect(await repriced.json()).toMatchObject({
    result: {
      currency: "EUR",
      subtotal: 6900,
      priceChanges: [
        {
          variantId: "sand",
          previous: { currency: "USD", unitAmount: 2300 },
          current: { currency: "EUR", unitAmount: 2300 },
        },
        {
          variantId: "slate",
          previous: { currency: "USD", unitAmount: 2300 },
          current: { currency: "EUR", unitAmount: 2300 },
        },
      ],
    },
  });
  await writeVariant("sand", { currency: "EUR", inventory: 1 });
  expect((await quote(owner)).status).toBe(409);
  await writeVariant("sand", { currency: "EUR", priceCents: Number.MAX_SAFE_INTEGER });
  expect((await quote(owner)).status).toBe(409);
  await writeVariant("sand", { currency: "EUR", isActive: false });
  expect((await quote(owner)).status).toBe(404);
  await writeVariant("sand", { currency: "EUR" });
  await commitDocument("product", "mug", { title: "Mug", published: false });
  expect((await quote(owner)).status).toBe(404);
}, 20_000);

it("requires a fresh quote after catalog or cart changes and stores the accepted prices privately", async () => {
  expect((await setItem(owner, "sand", 1)).status).toBe(200);
  const oldPrice = await getQuoteVersion(owner);
  const overwritePrice = await op("save", {
    token: owner,
    method: "POST",
    input: {
      collection: "product_variant",
      id: "sand",
      doc: { ...variant, sku: "SAND", priceCents: 1 },
      publish: true,
    },
  });
  expect(overwritePrice.status).toBe(401);
  expect(
    (await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.priceCents,
  ).toBe(2300);
  await writeVariant("sand", { priceCents: 3100 });

  const requestId = randomUUID();
  const stalePrice = await confirm(owner, oldPrice, requestId);
  expect(stalePrice.status).toBe(409);
  expect(await stalePrice.json()).toMatchObject({
    error: { details: { reason: "QUOTE_CHANGED" } },
  });
  const oldQuantity = await getQuoteVersion(owner);
  expect((await setItem(owner, "sand", 2)).status).toBe(200);
  const staleQuantity = await confirm(owner, oldQuantity, requestId);
  expect(staleQuantity.status).toBe(409);
  expect(await staleQuantity.json()).toMatchObject({
    error: { details: { reason: "QUOTE_CHANGED" } },
  });
  expect((await listAs(context, { collection: "checkout_attempt" })).items).toHaveLength(0);

  const version = await getQuoteVersion(owner);
  const tampered = await op("tancommerceConfirmCheckout", {
    token: owner,
    method: "POST",
    input: { quoteVersion: version, requestId, subtotal: 1 },
  });
  expect(tampered.status).toBe(400);
  expect((await confirm(undefined, version, requestId)).status).toBe(401);
  expect((await setItem(otherShopper, "sand", 2)).status).toBe(200);
  expect((await confirm(otherShopper, version, requestId)).status).toBe(409);

  const [accepted, retry] = await Promise.all([
    confirm(owner, version, requestId),
    confirm(owner, version, requestId),
  ]);
  expect(accepted.status).toBe(200);
  expect(retry.status).toBe(200);
  const body = await accepted.json();
  expect(body).toMatchObject({
    result: { status: "reserved", quoteVersion: version, currency: "USD", subtotal: 6200 },
  });
  expect(await retry.json()).toEqual(body);
  const { id } = confirmedCheckoutSchema.parse(body).result;
  const stored = await listAs(context, { collection: "checkout_attempt" });
  expect(stored.items).toHaveLength(1);
  expect(stored.items[0]).toMatchObject({
    id,
    doc: {
      published: false,
      quote: {
        version,
        items: [{ variantId: "sand", quantity: 2, unitAmount: 3100, lineSubtotal: 6200 }],
      },
    },
  });
  expect(await listPending()).toHaveLength(0);

  await writeVariant("sand", { priceCents: 3800 });
  expect(await (await confirm(owner, version, requestId)).json()).toEqual(body);
  const changed = await getQuoteVersion(owner);
  const reusedId = await confirm(owner, changed, requestId);
  expect(reusedId.status).toBe(409);
  expect(await reusedId.json()).toMatchObject({
    error: { details: { reason: "REQUEST_ID_REUSED" } },
  });
  const existingHold = await confirm(owner, changed, randomUUID());
  expect(existingHold.status).toBe(409);
  expect(await existingHold.json()).toMatchObject({
    error: { details: { reason: "CART_ALREADY_RESERVED" } },
  });

  for (const token of [undefined, otherShopper, staff]) {
    const direct = await op("get", { token, input: { collection: "checkout_attempt", id } });
    expect(await direct.json()).toEqual({ result: null });
    const listed = await op("list", { token, input: { collection: "checkout_attempt" } });
    expect(await listed.json()).toMatchObject({ result: { items: [], total: 0 } });
  }
  await expect(commitDocument("checkout_attempt", id, { published: true })).rejects.toThrow(
    "must remain unpublished",
  );
}, 20_000);

it("reserves the last unit once and frees it on expiration without changing catalog inventory", async () => {
  await writeVariant("sand", { inventory: 1 });
  expect((await setItem(owner, "sand", 1)).status).toBe(200);
  expect((await setItem(otherShopper, "sand", 1)).status).toBe(200);
  const shoppers = await Promise.all(
    [owner, otherShopper].map(async (token) => ({
      token,
      version: await getQuoteVersion(token),
      requestId: randomUUID(),
    })),
  );
  const responses = await Promise.all(
    shoppers.map(({ token, version, requestId }) => confirm(token, version, requestId)),
  );
  expect(responses.map(({ status }) => status).sort((a, b) => a - b)).toEqual([200, 409]);
  const winnerIndex = responses.findIndex(({ status }) => status === 200);
  const winner = shoppers[winnerIndex];
  const loser = shoppers[1 - winnerIndex];
  const { id, expiresAt } = confirmedCheckoutSchema.parse(
    await responses[winnerIndex].json(),
  ).result;
  expect(await responses[1 - winnerIndex].json()).toMatchObject({
    error: { details: { reason: "STOCK_UNAVAILABLE" } },
  });
  expect((await listAs(context, { collection: "checkout_attempt" })).items).toHaveLength(1);

  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse(expiresAt));
  try {
    const expired = await confirm(winner.token, winner.version, winner.requestId);
    expect(expired.status).toBe(409);
    expect(await expired.json()).toMatchObject({
      error: { details: { reason: "RESERVATION_EXPIRED" } },
    });
    const next = await confirm(loser.token, loser.version, loser.requestId);
    expect(next.status).toBe(200);
    expect(confirmedCheckoutSchema.parse(await next.json()).result.id).not.toBe(id);
  } finally {
    clock.mockRestore();
  }
  const catalog = await getAs(context, { collection: "product_variant", id: "sand" });
  expect(catalog?.doc.inventory).toBe(1);
  expect((await listAs(context, { collection: "checkout_attempt" })).items).toHaveLength(2);
}, 20_000);

it("rolls back a confirmed hold if the surrounding storage transaction fails", async () => {
  await setItem(owner, "slate", 1);
  const version = await getQuoteVersion(owner);
  const requestId = randomUUID();
  const storage = await getStorage();
  await expect(
    storage.transaction(async () => {
      expect((await confirm(owner, version, requestId)).status).toBe(200);
      throw new Error("Interrupted transaction");
    }),
  ).rejects.toThrow("Interrupted transaction");
  expect((await listAs(context, { collection: "checkout_attempt" })).items).toHaveLength(0);
  expect((await confirm(owner, version, requestId)).status).toBe(200);
}, 20_000);

it("invalidates a review when its shipping selection or adjustments change without changing the total", async () => {
  expect((await setItem(owner, "sand", 2)).status).toBe(200);
  await commitDocument("shipping_zone", "default-shipping-zone", {
    name: "Default shipping zone",
    order: 0,
    published: false,
  });
  for (const [id, amount] of [
    ["standard", 450],
    ["priority", 500],
    ["replacement", 450],
  ] as const) {
    await commitDocument("shipping_method", id, {
      name: id,
      zone: "default-shipping-zone",
      type: "flat",
      flatRateAmountMinor: amount,
      flatRateCurrency: "USD",
      enabled: true,
      published: false,
    });
  }
  const adjustments = { shipping: 450, discount: 250, tax: 300, shippingMethodId: "standard" };
  setAdjustments(adjustments);
  const review = await (await op("tancommerceGetCheckoutQuote", { token: owner })).json();
  expect(review).toMatchObject({
    result: { currency: "USD", subtotal: 4600, adjustments, payableAmount: 5100 },
  });
  const requestId = randomUUID();
  setAdjustments({ shipping: 500, discount: 300, tax: 300, shippingMethodId: "priority" });
  const changed = await confirm(owner, quoteVersion(review), requestId);
  expect(changed.status).toBe(409);
  expect(await changed.json()).toMatchObject({ error: { details: { reason: "QUOTE_CHANGED" } } });
  const fresh = await getQuoteVersion(owner);
  const stripe = stripeFixture();
  setAdjustments(null);
  const unavailable = await confirm(owner, fresh, requestId);
  expect(unavailable.status).toBe(409);
  expect(await unavailable.json()).toMatchObject({
    error: { details: { reason: "ADJUSTMENTS_UNAVAILABLE" } },
  });
  expect((await listAs(context, { collection: "checkout_attempt" })).items).toHaveLength(0);
  expect(stripe.creates).toHaveLength(0);

  setAdjustments({ ...adjustments, shippingMethodId: "replacement" });
  expect((await confirm(owner, fresh, requestId)).status).toBe(409);
  expect(stripe.creates).toHaveLength(0);
  const replacement = await getQuoteVersion(owner);
  const accepted = await confirm(owner, replacement, requestId);
  expect(accepted.status).toBe(200);
  expect(await accepted.json()).toMatchObject({ result: { payableAmount: 5100 } });
  expect(stripe.creates).toHaveLength(0);
}, 20_000);

it("records only the shopper classification verified by the confirmation host", async () => {
  for (const [token, shopperKind] of [
    [guest, "guest"],
    [owner, "account"],
  ]) {
    await setItem(token, "sand", 1);
    const quoteVersion = await getQuoteVersion(token);
    const requestId = randomUUID();
    for (const proposed of ["guest", "account"]) {
      const response = await op("tancommerceConfirmCheckout", {
        token,
        method: "POST",
        input: { quoteVersion, requestId, shopperKind: proposed },
      });
      expect(response.status).toBe(400);
    }
    const response = await confirm(token, quoteVersion, requestId);
    const { id } = confirmedCheckoutSchema.parse(await response.json()).result;
    expect((await getAs(context, { collection: "checkout_attempt", id }))?.doc.shopperKind).toBe(
      shopperKind,
    );
  }
  expect((await listAs(context, { collection: "checkout_attempt" })).items).toHaveLength(2);
});

it("rejects adding a retained variant whose published parent is external", async () => {
  await commitDocument("product", "mug", {
    title: "Mug",
    productType: "external",
    externalUrl: "https://seller.example/mug",
    published: true,
  });
  const response = await setItem(owner, "sand", 1);
  expect(response.status).toBe(404);
  const cart = await op("tancommerceGetCart", { token: owner });
  expect(await cart.json()).toMatchObject({ result: { items: [] } });
}, 30_000);

it("rejects adding a retained variant whose published parent is grouped", async () => {
  await commitDocument("product", "mug", {
    title: "Mug",
    productType: "grouped",
    groupedProducts: [],
    published: true,
  });
  const response = await setItem(owner, "sand", 1);
  expect(response.status).toBe(404);
  expect(await (await op("tancommerceGetCart", { token: owner })).json()).toMatchObject({
    result: { items: [] },
  });
}, 30_000);

it("rejects a stale group-parent cart line before checkout and still allows removing it", async () => {
  expect((await setItem(owner, "sand", 1)).status).toBe(200);
  const reviewed = await getQuoteVersion(owner);
  await commitDocument("product", "mug", {
    title: "Mug",
    productType: "grouped",
    groupedProducts: [],
    published: true,
  });
  expect((await quote(owner)).status).toBe(404);
  expect((await confirm(owner, reviewed, randomUUID())).status).toBe(404);
  expect((await listAs(context, { collection: "checkout_attempt" })).items).toHaveLength(0);
  expect((await setItem(owner, "sand", 0)).status).toBe(200);
  expect(await (await op("tancommerceGetCart", { token: owner })).json()).toMatchObject({
    result: { items: [] },
  });
}, 30_000);

it("rejects a stale external conversion before confirmation and permits removing the line", async () => {
  expect((await setItem(owner, "sand", 1)).status).toBe(200);
  const reviewed = await getQuoteVersion(owner);
  await commitDocument("product", "mug", {
    title: "Mug",
    productType: "external",
    externalUrl: "https://seller.example/mug",
    published: true,
  });
  expect((await quote(owner)).status).toBe(404);
  expect((await confirm(owner, reviewed, randomUUID())).status).toBe(404);
  expect((await listAs(context, { collection: "checkout_attempt" })).items).toHaveLength(0);
  expect((await setItem(owner, "sand", 0)).status).toBe(200);
  expect(await (await op("tancommerceGetCart", { token: owner })).json()).toMatchObject({
    result: { items: [] },
  });
}, 30_000);

it("enforces sold-individually limits across product variants and rechecks stale carts", async () => {
  await commitDocument("product", "mug", {
    title: "Mug",
    soldIndividually: true,
    published: true,
  });
  const publicProduct = await getAs(publicContext(), { collection: "product", id: "mug" });
  expect(JSON.stringify(publicProduct)).not.toContain("soldIndividually");

  expect((await setItem(owner, "sand", 2)).status).toBe(409);
  expect((await setItem(owner, "sand", 1)).status).toBe(200);
  const secondVariant = await setItem(owner, "slate", 1);
  expect(secondVariant.status).toBe(409);
  expect(await secondVariant.json()).toMatchObject({
    error: { details: { reason: "SOLD_INDIVIDUALLY" } },
  });
  expect(await (await op("tancommerceGetCart", { token: owner })).json()).toMatchObject({
    result: { items: [{ variantId: "sand", quantity: 1 }] },
  });

  expect((await setItem(owner, "sand", 0)).status).toBe(200);
  await commitDocument("product", "mug", {
    title: "Mug",
    soldIndividually: false,
    published: true,
  });
  expect((await setItem(owner, "sand", 1)).status).toBe(200);
  expect((await setItem(owner, "slate", 1)).status).toBe(200);
  const reviewed = await getQuoteVersion(owner);
  await commitDocument("product", "mug", {
    title: "Mug",
    soldIndividually: true,
    published: true,
  });

  const quoteAfterPolicyChange = await quote(owner);
  expect(quoteAfterPolicyChange.status).toBe(409);
  expect(await quoteAfterPolicyChange.json()).toMatchObject({
    error: { details: { reason: "SOLD_INDIVIDUALLY" } },
  });
  const staleConfirmation = await confirm(owner, reviewed, randomUUID());
  expect(staleConfirmation.status).toBe(409);
  expect(await staleConfirmation.json()).toMatchObject({
    error: { details: { reason: "SOLD_INDIVIDUALLY" } },
  });
  expect((await listAs(context, { collection: "checkout_attempt" })).items).toHaveLength(0);
}, 30_000);

it("discovers a configured mixed carrier offer and binds its packages to confirmation", async () => {
  expect((await setItem(owner, "sand", 1)).status).toBe(200);
  await commitDocument("shipping_zone", "mixed-zone", {
    name: "Mixed",
    order: 0,
    locations: [{ type: "country", countryCode: "US" }],
    postcodes: [],
    published: false,
  });
  await commitDocument("shipping_method", "mixed-carrier", {
    name: "Relay and Fez",
    zone: "mixed-zone",
    type: "weight",
    order: 0,
    enabled: true,
    published: false,
  });
  expect(
    (
      await op("tancommerceSetCheckoutDestination", {
        token: owner,
        method: "POST",
        input: { destination: { country: "US" } },
      })
    ).status,
  ).toBe(200);
  const offer = {
    methodId: "mixed-carrier",
    amount: 900,
    revision: "first-offer",
    packages: [
      { id: "relay", amount: 500 },
      { id: "fez", amount: 400 },
    ],
  };
  setAdjustments({ ...noAdjustments, shippingOffers: [offer] });
  expect(await (await quote(owner)).json()).toMatchObject({
    result: {
      shippingMethodRequired: true,
      shippingMethods: [
        { id: "mixed-carrier", name: "Relay and Fez", amount: 900, currency: "USD" },
      ],
    },
  });
  expect(
    (
      await op("tancommerceSetCheckoutShippingMethod", {
        token: owner,
        method: "POST",
        input: { shippingMethodId: "mixed-carrier" },
      })
    ).status,
  ).toBe(200);
  setAdjustments({
    ...noAdjustments,
    shipping: 900,
    shippingMethodId: "mixed-carrier",
    shippingOffers: [offer],
  });
  const original = await (await quote(owner)).json();
  expect(original).toMatchObject({ result: { adjustments: { shippingPackages: offer.packages } } });
  expect(JSON.stringify(original)).not.toContain("first-offer");
  setAdjustments({
    ...noAdjustments,
    shipping: 900,
    shippingMethodId: "mixed-carrier",
    shippingOffers: [{ ...offer, revision: "replacement-offer" }],
  });
  const stale = await confirm(owner, quoteVersion(original), randomUUID());
  expect(stale.status).toBe(409);
  expect(await stale.json()).toMatchObject({ error: { details: { reason: "QUOTE_CHANGED" } } });
  const accepted = await confirm(owner, await getQuoteVersion(owner), randomUUID());
  expect(accepted.status, await accepted.clone().text()).toBe(200);
  const attempt = (await listAs(context, { collection: "checkout_attempt" })).items[0];
  expect(attempt?.doc.quote).toMatchObject({ adjustments: { shippingPackages: offer.packages } });
}, 20_000);

it("prices a standalone weight method and offers opted-in pickup from a broader zone", async () => {
  setCheckoutAdjustmentResolverEnabled(false);
  const savedVariant = await getAs(context, { collection: "product_variant", id: "sand" });
  if (!savedVariant) {
    throw new Error("Missing sample variant.");
  }
  await commitDocument("product_variant", "sand", { ...savedVariant.doc, weight: "2" });
  expect((await setItem(owner, "sand", 2)).status).toBe(200);
  for (const [id, region, order] of [
    ["local", "NY", 0],
    ["country", undefined, 1],
  ] as const) {
    await commitDocument("shipping_zone", id, {
      name: id,
      order,
      locations: [
        region
          ? { type: "region", countryCode: "US", regionCode: region }
          : { type: "country", countryCode: "US" },
      ],
      postcodes: [],
      published: false,
    });
  }
  await commitDocument("shipping_method", "by-weight", {
    name: "By weight",
    zone: "local",
    type: "weight",
    order: 0,
    enabled: true,
    weightRate: { currency: "USD", baseMinor: 200, perGramMinor: 0.1 },
    published: false,
  });
  const pickup = {
    location: "Collection desk",
    hours: "Mon to Fri",
    instructions: "Bring your order number.",
  };
  await commitDocument("shipping_method", "collection", {
    name: "Collection",
    zone: "country",
    type: "pickup",
    order: 0,
    enabled: true,
    pickupAcrossZones: true,
    pickup,
    published: false,
  });
  await commitDocument("shipping_method", "country-flat", {
    name: "Other delivery",
    zone: "country",
    type: "flat",
    order: 1,
    enabled: true,
    published: false,
  });
  const destination = await op("tancommerceSetCheckoutDestination", {
    token: owner,
    method: "POST",
    input: { destination: { country: "US", region: "NY" } },
  });
  expect(destination.status).toBe(200);
  expect(await (await quote(owner)).json()).toMatchObject({
    result: {
      shippingMethods: [
        { id: "by-weight", amount: 381, currency: "USD" },
        { id: "collection", amount: 0, currency: "USD", pickup },
      ],
    },
  });
  for (const [shippingMethodId, shipping] of [
    ["by-weight", 381],
    ["collection", 0],
  ] as const) {
    const selected = await op("tancommerceSetCheckoutShippingMethod", {
      token: owner,
      method: "POST",
      input: { shippingMethodId },
    });
    expect(selected.status, await selected.clone().text()).toBe(200);
    const review = await (await quote(owner)).json();
    expect(review).toMatchObject({
      result: {
        adjustments: {
          shipping,
          shippingMethodId,
          ...(shippingMethodId === "collection" ? { pickup } : null),
        },
      },
    });
  }
  await commitDocument("shipping_method", "collection", {
    name: "Collection",
    zone: "country",
    type: "pickup",
    order: 0,
    enabled: true,
    pickupAcrossZones: true,
    published: false,
  });
  const defaultPickupReview = await (await quote(owner)).json();
  expect(defaultPickupReview).toHaveProperty("result.adjustments.pickup", {});
  expect(defaultPickupReview).not.toHaveProperty("result.acceptsShippingStreet");
  const rejected = await op("tancommerceConfirmCheckout", {
    token: owner,
    method: "POST",
    input: {
      quoteVersion: quoteVersion(defaultPickupReview),
      requestId: randomUUID(),
      shippingStreet: { line1: "12 Test Street" },
    },
  });
  expect(rejected.status).toBe(409);
  const confirmation = await confirm(owner, quoteVersion(defaultPickupReview), randomUUID());
  expect(confirmation.status).toBe(200);
  const { id } = confirmedCheckoutSchema.parse(await confirmation.json()).result;
  const attempt = await getAs(context, { collection: "checkout_attempt", id });
  expect(attempt?.doc).toMatchObject({ quote: { adjustments: { pickup: {} } } });
  expect(attempt?.doc.shippingDestination).toEqual({});
}, 20_000);

const addGrouped = (
  token: string | undefined,
  selections: Array<{ variantId: string; quantity: number }>,
  groupId = "group-test",
) =>
  op("tancommerceAddGroupedCartItems", { token, method: "POST", input: { groupId, selections } });

it("adds grouped children atomically using published membership and current quantities", async () => {
  await commitDocument("product", "group-child", {
    title: "Child",
    productType: "simple",
    published: true,
  });
  await commitDocument("product_variant", "group-child-v", {
    product: "group-child",
    sku: "GROUP-CHILD",
    currency: "USD",
    priceCents: 1200,
    inventory: 3,
    isActive: true,
    published: true,
  });
  await commitDocument("product", "group-test", {
    title: "Group",
    productType: "grouped",
    groupedProducts: ["mug", "group-child"],
    published: true,
  });
  expect((await addGrouped(undefined, [{ variantId: "sand", quantity: 1 }])).status).toBe(401);
  const first = await addGrouped(owner, [
    { variantId: "sand", quantity: 1 },
    { variantId: "group-child-v", quantity: 2 },
  ]);
  expect(first.status).toBe(200);
  expect(await first.json()).toMatchObject({
    result: {
      items: [
        { variantId: "sand", quantity: 1, unitAmount: 2300 },
        { variantId: "group-child-v", quantity: 2, unitAmount: 1200 },
      ],
    },
  });
  const second = await addGrouped(owner, [{ variantId: "sand", quantity: 1 }]);
  expect(second.status).toBe(200);
  const before = await (await op("tancommerceGetCart", { token: owner })).json();
  expect(before).toMatchObject({ result: { items: [{ quantity: 2 }, { quantity: 2 }] } });
  expect(
    (
      await addGrouped(owner, [
        { variantId: "sand", quantity: 1 },
        { variantId: "group-child-v", quantity: 2 },
      ])
    ).status,
  ).toBe(409);
  expect(
    (
      await addGrouped(owner, [
        { variantId: "sand", quantity: 1 },
        { variantId: "sand", quantity: 1 },
      ])
    ).status,
  ).toBe(409);
  expect((await addGrouped(owner, [{ variantId: "sand", quantity: 1 }], "mug")).status).toBe(404);
  await commitDocument("product", "other-group-test", {
    title: "Other group",
    productType: "grouped",
    groupedProducts: ["group-child"],
    published: true,
  });
  expect(
    (await addGrouped(owner, [{ variantId: "sand", quantity: 1 }], "other-group-test")).status,
  ).toBe(404);
  await commitDocument("product", "draft-group-test", {
    title: "Draft group",
    productType: "grouped",
    groupedProducts: ["mug"],
    published: false,
  });
  expect(
    (await addGrouped(owner, [{ variantId: "sand", quantity: 1 }], "draft-group-test")).status,
  ).toBe(404);

  expect(await (await op("tancommerceGetCart", { token: owner })).json()).toEqual(before);
  expect(await (await op("tancommerceGetCart", { token: otherShopper })).json()).toEqual({
    result: { items: [], currency: null },
  });
}, 30_000);

it("starts Stripe checkout with the confirmed whole-yen amount", async () => {
  const stripe = stripeFixture();
  await commitDocument("product_variant", "yen-variant", {
    ...variant,
    sku: "YEN-FIXTURE",
    priceCents: 1400,
    currency: "JPY",
    virtual: true,
  });
  expect((await setItem(owner, "yen-variant", 1)).status).toBe(200);
  const confirmation = await confirm(
    owner,
    await getQuoteVersion(owner),
    randomUUID(),
    "yen-fixture@example.test",
  );
  expect(confirmation.status).toBe(200);
  const checkoutId = confirmedCheckoutSchema.parse(await confirmation.json()).result.id;
  const started = await op("tancommerceStartCheckout", {
    token: owner,
    method: "POST",
    input: { checkoutId, paymentMethodSelected: true },
  });
  expect(started.status).toBe(200);
  expect(stripe.creates).toHaveLength(1);
  expect(stripe.creates[0]?.form.get("line_items[0][price_data][currency]")).toBe("jpy");
  expect(stripe.creates[0]?.form.get("line_items[0][price_data][unit_amount]")).toBe("1400");
}, 20_000);

it("quotes a city-restricted zone and drops its method when the city changes", async () => {
  for (const [id, order, price, cities] of [
    ["local-city", 0, 350, ["Málaga Centro"]],
    ["country-fallback", 0, 800, []],
  ] as const) {
    await commitDocument("shipping_zone", id, {
      name: id,
      order,
      locations: [{ type: "country", countryCode: "ES" }],
      cities,
      published: false,
    });
    await commitDocument("shipping_method", id + "-rate", {
      name: id,
      zone: id,
      type: "flat",
      flatRateAmountMinor: price,
      flatRateCurrency: "USD",
      enabled: true,
      published: false,
    });
  }
  await expect(loadShippingZoneCities({ country: "ES" })).resolves.toEqual(["Málaga Centro"]);
  await expect(loadShippingZoneCities({ country: "US" })).resolves.toEqual([]);
  expect((await setItem(owner, "sand", 1)).status).toBe(200);
  expect(
    (
      await op("tancommerceSetCheckoutDestination", {
        token: owner,
        method: "POST",
        input: { destination: { country: "ES", city: "  malaga   centro " } },
      })
    ).status,
  ).toBe(200);
  setCheckoutAdjustmentResolverEnabled(false);
  const local = await op("tancommerceGetCheckoutQuote", { token: owner });
  expect(await local.json()).toMatchObject({
    result: { shippingMethods: [{ id: "local-city-rate", amount: 350 }] },
  });
  expect(
    (
      await op("tancommerceSetCheckoutShippingMethod", {
        token: owner,
        method: "POST",
        input: { shippingMethodId: "local-city-rate" },
      })
    ).status,
  ).toBe(200);
  const priced = await op("tancommerceGetCheckoutQuote", { token: owner });
  expect(await priced.json()).toMatchObject({
    result: { adjustments: { shipping: 350, shippingMethodId: "local-city-rate" } },
  });

  expect(
    (
      await op("tancommerceSetCheckoutDestination", {
        token: owner,
        method: "POST",
        input: { destination: { country: "ES", city: "Marbella" } },
      })
    ).status,
  ).toBe(200);
  const fallback = await op("tancommerceGetCheckoutQuote", { token: owner });
  expect(await fallback.json()).toMatchObject({
    result: { shippingMethods: [{ id: "country-fallback-rate", amount: 800 }] },
  });
});

it("starts a shopper-owned Stripe Payment Element session and settles the reviewed quote", async () => {
  const stripe = stripeFixture();
  vi.stubGlobal("fetch", stripe.fetchStripe);
  stripeCheckoutConfig.paymentElement = { publishableKey: "pk_test_fixture" };
  await setItem(owner, "sand", 1);
  const { id } = await confirmShopper(owner);
  expect((await start(otherShopper, id)).status).toBe(404);
  expect(stripe.creates).toHaveLength(0);
  const response = await start(owner, id);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toContain("no-store");
  const expected = {
    result: {
      checkoutId: id,
      paymentElement: {
        publishableKey: "pk_test_fixture",
        clientSecret: "cs_test_1_secret_fixture",
        returnUrl: `${origin}/checkout/result?checkoutId=${id}`,
      },
    },
  };
  expect(await response.json()).toEqual(expected);
  expect(await (await start(owner, id)).json()).toEqual(expected);
  expect(stripe.creates).toHaveLength(1);
  const form = stripe.creates[0]?.form;
  expect(form?.get("ui_mode")).toBe("elements");
  expect(form?.get("return_url")).toBe(expected.result.paymentElement.returnUrl);
  expect(form?.has("success_url")).toBe(false);
  expect(form?.get("line_items[0][price_data][unit_amount]")).toBe("2300");
  const stored = await getAs(context, { collection: "checkout_attempt", id });
  expect(JSON.stringify(stored)).not.toContain("cs_test_1_secret_fixture");

  delete stripeCheckoutConfig.paymentElement;
  expect((await start(owner, id)).status).toBe(409);
  const session = [...stripe.created.values()][0];
  if (!session) {
    throw new Error("Missing Stripe fixture session");
  }
  stripe.capture(session);
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  expect((await webhook(checkoutEvent("evt_embeddedpaymentelement", session))).status).toBe(204);
  expect(await getAs(context, { collection: "order", id })).toMatchObject({
    doc: { amount: 2300, currency: "USD", paymentStatus: "paid" },
  });
});

it("rejects bundle parents and stale simple lines until bundle checkout is supported", async () => {
  expect((await setItem(owner, "sand", 1)).status).toBe(200);
  const reviewed = await getQuoteVersion(owner);
  await commitDocument("product", "mug", { title: "Mug", productType: "bundle", published: true });
  expect((await setItem(owner, "sand", 1)).status).toBe(404);
  expect((await quote(owner)).status).toBe(404);
  expect((await confirm(owner, reviewed, randomUUID())).status).toBe(404);
  expect((await listAs(context, { collection: "checkout_attempt" })).items).toHaveLength(0);
  expect((await setItem(owner, "sand", 0)).status).toBe(200);
}, 30_000);
