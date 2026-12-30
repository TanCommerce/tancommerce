import { randomUUID } from "node:crypto";
import { commitDocument, getAs, systemContext } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { z } from "zod";
import { op, posFixture, setAdjustments, staff, viewer } from "./checkout-fixture.ts";

posFixture.enabled = true;
posFixture.customAmounts = true;

const locationId = "store-us";
const customAmounts = [
  { amount: 1000, name: "Gift wrapping", taxable: true },
  { amount: 200, taxable: false },
];
const quote = (input: object, token = staff) =>
  op("tancommerceQuotePosCart", { token, method: "POST", input });
const complete = (input: object, token = staff) =>
  op("tancommerceCompletePosCashSale", { token, method: "POST", input });

function emptyTaxBreakdown() {
  return {
    priceBasis: "exclusive" as const,
    lines: [],
    shipping: { taxClass: null, amount: 0, netAmount: 0, taxes: [], taxAmount: 0, grossAmount: 0 },
    taxAmount: 0,
  };
}

it("quotes and records standalone custom amounts with server tax and cash idempotency", async () => {
  setAdjustments({ shipping: 0, discount: 0, tax: 0, taxBreakdown: emptyTaxBreakdown() });
  const input = { locationId, items: [], customAmounts };
  const response = await quote(input);
  expect(response.status, await response.clone().text()).toBe(200);
  const result = z
    .object({ result: z.object({ version: z.string() }) })
    .parse(await response.json()).result;
  expect(await (await quote(input)).json()).toMatchObject({
    result: {
      subtotal: 0,
      payableAmount: 1300,
      adjustments: {
        tax: 100,
        fees: [
          {
            id: "pos_custom_1",
            name: "Gift wrapping",
            amount: 1000,
            taxAmount: 100,
            grossAmount: 1100,
          },
          { id: "pos_custom_2", name: "Custom amount", amount: 200, taxAmount: 0 },
        ],
      },
    },
  });
  const sale = {
    ...input,
    quoteVersion: result.version,
    requestId: randomUUID(),
    cashReceived: 1500,
  };
  const paid = await complete(sale);
  expect(paid.status, await paid.clone().text()).toBe(200);
  const receipt = z
    .object({ result: z.object({ orderId: z.string(), changeAmount: z.number() }) })
    .parse(await paid.json()).result;
  expect(receipt.changeAmount).toBe(200);
  expect(await (await complete(sale)).json()).toMatchObject({ result: receipt });
  expect((await complete({ ...sale, customAmounts: [{ amount: 1 }] })).status).toBe(409);
  const order = await getAs(systemContext("Verify POS custom amount order"), {
    collection: "order",
    id: receipt.orderId,
  });
  expect(order?.doc).toMatchObject({
    amount: 1300,
    items: [],
    pricingSnapshot: { adjustments: { tax: 100 } },
  });
  const settings = await op("tancommerceSavePosStoreSettings", {
    token: staff,
    method: "POST",
    input: {
      expectedVersion: "0",
      settings: {
        name: "Clay Shop",
        address: { line1: "1 Main Street", city: "New York", country: "US" },
        contact: { email: "store@example.test" },
        receiptPolicy: { email: true, print: true },
      },
    },
  });
  expect(settings.status, await settings.clone().text()).toBe(200);
  const history = await op("tancommerceGetPosOrderReceipt", {
    token: staff,
    input: { locationId, orderId: receipt.orderId },
  });
  expect(history.status, await history.clone().text()).toBe(200);
  expect(await history.json()).toMatchObject({
    result: {
      amount: 1300,
      adjustments: { fees: [{ name: "Gift wrapping" }, { name: "Custom amount" }] },
    },
  });
});

it("keeps custom amounts outside merchandise coupons and reprices on policy changes", async () => {
  setAdjustments({
    shipping: 0,
    discount: 0,
    tax: 0,
    taxBreakdown: {
      ...emptyTaxBreakdown(),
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
    },
  });
  const input = { locationId, items: [{ variantId: "sand", quantity: 1 }], customAmounts };
  const response = await quote(input);
  expect(response.status, await response.clone().text()).toBe(200);
  const result = z
    .object({ result: z.object({ version: z.string(), payableAmount: z.number() }) })
    .parse(await response.json()).result;
  expect(result.payableAmount).toBe(3600);
  posFixture.customPolicyVersion = "v2";
  try {
    expect(
      (
        await complete({
          ...input,
          quoteVersion: result.version,
          requestId: randomUUID(),
          cashReceived: 4000,
        })
      ).status,
    ).toBe(409);
  } finally {
    posFixture.customPolicyVersion = "v1";
  }
});

it("rejects unauthorized, malformed and coupon-only custom charges", async () => {
  const input = { locationId, items: [], customAmounts };
  expect((await quote(input, viewer)).status).toBe(403);
  expect((await quote({ ...input, customAmounts: [{ amount: -1 }] })).status).toBe(400);
  expect(
    (await quote({ ...input, customAmounts: [{ amount: 10, taxClass: "forged" }] })).status,
  ).toBe(400);
  expect((await quote({ ...input, couponCodes: ["SAVE"] })).status).toBe(409);
  expect((await quote({ locationId, items: [] })).status).toBe(409);
  setAdjustments({ shipping: 0, discount: 0, tax: 0 });
  expect((await quote(input)).status).toBe(409);
});

it("applies coupon discounts only to merchandise, never to custom amounts", async () => {
  await commitDocument("coupon", "pos-ten", {
    code: "pos-ten",
    status: "active",
    discountType: "percent",
    amount: 1000,
    published: false,
  });
  setAdjustments({
    shipping: 0,
    discount: 0,
    tax: 0,
    taxBreakdown: {
      ...emptyTaxBreakdown(),
      lines: [
        {
          variantId: "sand",
          taxClass: "",
          amount: 2070,
          netAmount: 2070,
          taxes: [],
          taxAmount: 0,
          grossAmount: 2070,
        },
      ],
    },
  });
  const response = await quote({
    locationId,
    items: [{ variantId: "sand", quantity: 1 }],
    couponCodes: ["pos-ten"],
    customAmounts,
  });
  expect(response.status, await response.clone().text()).toBe(200);
  expect(await response.json()).toMatchObject({
    result: {
      subtotal: 2300,
      payableAmount: 3370,
      adjustments: {
        discount: 230,
        tax: 100,
        fees: [{ amount: 1000 }, { amount: 200 }],
      },
    },
  });
});

it("rejects separately taxed host fees when custom charges need joint rounding", async () => {
  setAdjustments({
    shipping: 0,
    discount: 0,
    tax: 0,
    fees: [
      {
        id: "host-fee",
        name: "Host fee",
        amount: 100,
        taxable: true,
        taxClass: "",
        taxes: [],
        taxAmount: 0,
        grossAmount: 100,
      },
    ],
  });
  expect((await quote({ locationId, items: [], customAmounts })).status).toBe(409);
});
