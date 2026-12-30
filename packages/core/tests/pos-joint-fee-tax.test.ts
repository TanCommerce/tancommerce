import { randomUUID } from "node:crypto";
import { getAs, systemContext } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { z } from "zod";
import { op, posFixture, setAdjustments, staff } from "./checkout-fixture.ts";

posFixture.enabled = true;
posFixture.customAmounts = true;

const input = {
  locationId: "store-us",
  items: [],
  customAmounts: [{ amount: 5, taxable: true }],
};
const quote = () => op("tancommerceQuotePosCart", { token: staff, method: "POST", input });

function setHostFee() {
  setAdjustments({
    shipping: 0,
    discount: 0,
    tax: 1,
    fees: [
      {
        id: "service-fee",
        name: "Service fee",
        amount: 5,
        taxable: true,
        taxClass: "",
        taxes: [{ rateId: "pos-vat", amount: 1 }],
        taxAmount: 1,
        grossAmount: 6,
      },
    ],
    taxBreakdown: {
      priceBasis: "exclusive",
      lines: [],
      shipping: {
        taxClass: null,
        amount: 0,
        netAmount: 0,
        taxes: [],
        taxAmount: 0,
        grossAmount: 0,
      },
      taxAmount: 1,
    },
  });
}

it("reconciles jointly rounded host and POS fee taxes in cash orders", async () => {
  setHostFee();
  posFixture.jointFeeTax = "valid";
  try {
    const response = await quote();
    expect(response.status, await response.clone().text()).toBe(200);
    const result = z
      .object({ result: z.object({ version: z.string(), payableAmount: z.number() }) })
      .parse(await response.json()).result;
    expect(result.payableAmount).toBe(11);
    const sale = await op("tancommerceCompletePosCashSale", {
      token: staff,
      method: "POST",
      input: { ...input, quoteVersion: result.version, requestId: randomUUID(), cashReceived: 20 },
    });
    expect(sale.status, await sale.clone().text()).toBe(200);
    const { orderId } = z
      .object({ result: z.object({ orderId: z.string() }) })
      .parse(await sale.json()).result;
    const order = await getAs(systemContext("Verify joint fee tax"), {
      collection: "order",
      id: orderId,
    });
    expect(order?.doc).toMatchObject({
      amount: 11,
      pricingSnapshot: {
        adjustments: {
          tax: 1,
          fees: [
            { id: "service-fee", taxAmount: 0 },
            { id: "pos_custom_1", taxAmount: 1 },
          ],
        },
      },
    });
  } finally {
    posFixture.jointFeeTax = "none";
  }
});

it("rejects missing or substituted host fee tax allocations", async () => {
  setHostFee();
  expect((await quote()).status).toBe(409);
  posFixture.jointFeeTax = "invalid";
  try {
    expect((await quote()).status).toBe(409);
  } finally {
    posFixture.jointFeeTax = "none";
  }
});
