import { randomUUID } from "node:crypto";
import { getAs, systemContext } from "@tanstack/cms-core/server";
import { z } from "zod";
import { expect, it } from "vite-plus/test";
import { op, posFixture, staff, viewer } from "./checkout-fixture.ts";

posFixture.enabled = true;

async function cashOrder() {
  const cart = { locationId: "store-us", items: [{ variantId: "sand", quantity: 1 }] };
  const quoted = await op("tancommerceQuotePosCart", { token: staff, method: "POST", input: cart });
  expect(quoted.status).toBe(200);
  const { version } = z
    .object({ result: z.object({ version: z.hash("sha256") }) })
    .parse(await quoted.json()).result;
  const sale = await op("tancommerceCompletePosCashSale", {
    token: staff,
    method: "POST",
    input: { ...cart, quoteVersion: version, requestId: randomUUID(), cashReceived: 2500 },
  });
  expect(sale.status).toBe(200);
  return z.object({ result: z.object({ orderId: z.string() }) }).parse(await sale.json()).result
    .orderId;
}

it("records only authorized cash refunds, with replay and amount bounds", async () => {
  const orderId = await cashOrder();
  const refund = {
    orderId,
    requestId: randomUUID(),
    amount: 1000,
    externalReference: "cash-drawer-1",
  };
  const record = (token: string, input: typeof refund) =>
    op("tancommerceRecordManualOrderRefund", { token, method: "POST", input });
  expect((await record(viewer, refund)).status).toBe(403);
  const first = await record(staff, refund);
  expect(first.status).toBe(200);
  expect(await first.json()).toMatchObject({
    result: {
      status: "recorded",
      duplicate: false,
      refundedAmount: 1000,
      paymentStatus: "partially_refunded",
    },
  });
  const replay = await record(staff, refund);
  expect(await replay.json()).toMatchObject({ result: { duplicate: true, refundedAmount: 1000 } });
  expect((await record(staff, { ...refund, amount: 1100 })).status).toBe(409);
  expect(
    (
      await record(staff, {
        ...refund,
        requestId: randomUUID(),
        externalReference: "cash-drawer-2",
        amount: 1301,
      })
    ).status,
  ).toBe(409);
  const final = await record(staff, {
    ...refund,
    requestId: randomUUID(),
    externalReference: "cash-drawer-2",
    amount: 1300,
  });
  expect(await final.json()).toMatchObject({
    result: { refundedAmount: 2300, paymentStatus: "refunded" },
  });
  const system = systemContext("Verify POS cash refund");
  expect((await getAs(system, { collection: "order", id: orderId }))?.doc.paymentStatus).toBe(
    "refunded",
  );
  expect((await getAs(system, { collection: "product_variant", id: "sand" }))?.doc.inventory).toBe(
    3,
  );
  const history = await op("tancommerceListPosOrders", {
    token: staff,
    input: { locationId: "store-us" },
  });
  expect(await history.json()).toMatchObject({
    result: {
      items: [expect.objectContaining({ orderId, paymentStatus: "refunded", amount: 2300 })],
    },
  });
});

it("restocks selected cash-sale items only once after recording the refund", async () => {
  const orderId = await cashOrder();
  const input = {
    orderId,
    requestId: randomUUID(),
    amount: 2300,
    externalReference: "cash-drawer-restock",
    components: { items: [{ variantId: "sand", quantity: 1 }], shipping: false, fees: [] },
    restock: true,
  };
  const record = () =>
    op("tancommerceRecordManualOrderRefund", { token: staff, method: "POST", input });
  const first = await record();
  expect(first.status).toBe(200);
  expect(await first.json()).toMatchObject({
    result: { paymentStatus: "refunded", restocked: true },
  });
  const replay = await record();
  expect(await replay.json()).toMatchObject({ result: { duplicate: true, restocked: true } });
  expect(
    (
      await getAs(systemContext("Verify POS restock"), {
        collection: "product_variant",
        id: "sand",
      })
    )?.doc.inventory,
  ).toBe(4);
});
