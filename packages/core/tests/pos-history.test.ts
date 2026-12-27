import { randomUUID } from "node:crypto";
import { z } from "zod";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { setMailAdapter } from "../src/mail.ts";
import { deliverCustomerOrderConfirmation } from "../src/customer-order-confirmation.ts";
import type { MailMessage } from "../src/mail.ts";
import { getPosOrderReceipt, listPosOrderHistory } from "../src/pos-order-history.ts";
import { op, posFixture, staff, viewer } from "./checkout-fixture.ts";

posFixture.enabled = true;

beforeEach(async () => {
  const response = await op("tancommerceSavePosStoreSettings", {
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
  expect(response.status).toBe(200);
});

const cart = { locationId: "store-us", items: [{ variantId: "sand", quantity: 1 }] };

async function sale(receiptEmail?: string) {
  const quoted = await op("tancommerceQuotePosCart", { token: staff, method: "POST", input: cart });
  expect(quoted.status).toBe(200);
  const { version } = z
    .object({ result: z.object({ version: z.hash("sha256") }) })
    .parse(await quoted.json()).result;
  const response = await op("tancommerceCompletePosCashSale", {
    token: staff,
    method: "POST",
    input: {
      ...cart,
      quoteVersion: version,
      requestId: randomUUID(),
      cashReceived: 2500,
      ...(receiptEmail ? { receiptEmail } : null),
    },
  });
  expect(response.status).toBe(200);
  return z.object({ result: z.object({ orderId: z.string() }) }).parse(await response.json()).result
    .orderId;
}

const list = (token: string, locationId: string, cursor?: string) =>
  op("tancommerceListPosOrders", {
    token,
    input: { locationId, limit: 1, ...(cursor ? { cursor } : null) },
  });

it("lists and prints only verified sales in the authorized location and store", async () => {
  const first = await sale();
  const second = await sale();
  expect((await list(viewer, "store-us")).status).toBe(403);
  expect((await list(staff, "another-store")).status).toBe(403);
  const page = z
    .object({
      result: z.object({
        items: z.array(z.object({ orderId: z.string() })),
        nextCursor: z.string().nullable(),
      }),
    })
    .parse(await (await list(staff, "store-us")).json()).result;
  expect(page.items).toHaveLength(1);
  expect(page.nextCursor).not.toBeNull();
  const next = z
    .object({
      result: z.object({
        items: z.array(z.object({ orderId: z.string() })),
        nextCursor: z.string().nullable(),
      }),
    })
    .parse(await (await list(staff, "store-us", page.nextCursor ?? undefined)).json()).result;
  expect(
    [...page.items, ...next.items].map(({ orderId }) => orderId).sort((a, b) => a.localeCompare(b)),
  ).toEqual([first, second].sort((a, b) => a.localeCompare(b)));
  expect(next.nextCursor).toBeNull();
  const receipt = await op("tancommerceGetPosOrderReceipt", {
    token: staff,
    input: { locationId: "store-us", orderId: first },
  });
  expect(receipt.status).toBe(200);
  expect(await receipt.json()).toMatchObject({
    result: {
      orderId: first,
      amount: 2300,
      cashReceived: 2500,
      changeAmount: 200,
      items: [{ variantId: "sand", quantity: 1, unitAmount: 2300 }],
    },
  });
  expect(
    (
      await op("tancommerceGetPosOrderReceipt", {
        token: viewer,
        input: { locationId: "store-us", orderId: first },
      })
    ).status,
  ).toBe(403);
  await expect(getPosOrderReceipt("another-store", "store-us", first)).rejects.toThrow(
    "POS order not found",
  );
  await expect(getPosOrderReceipt("tancommerce", "another-location", first)).rejects.toThrow(
    "POS order not found",
  );
  expect((await listPosOrderHistory("another-store", "store-us", 10)).items).toEqual([]);
});

const deliver = (token: string, id: string) =>
  op("tancommerceSendPosOrderReceipt", {
    token,
    method: "POST",
    input: { locationId: "store-us", orderId: id },
  });

afterEach(() => setMailAdapter(null));

it("sends only the captured email receipt with a stable retry key", async () => {
  const orderId = await sale("shopper@example.test");
  const noEmailOrder = await sale();
  const messages: Array<MailMessage> = [];
  const send = vi.fn(async (message: MailMessage) => {
    messages.push(message);
    return {};
  });
  setMailAdapter({ send });
  expect(await deliverCustomerOrderConfirmation("tancommerce", { documentId: orderId })).toEqual({
    sent: false,
  });
  expect((await deliver(viewer, orderId)).status).toBe(403);
  expect((await deliver(staff, noEmailOrder)).status).toBe(409);
  expect((await deliver(staff, orderId)).status).toBe(200);
  expect((await deliver(staff, orderId)).status).toBe(200);
  expect(messages).toHaveLength(2);
  expect(messages[0]).toMatchObject({
    to: "shopper@example.test",
    text: expect.stringContaining("USD 23.00"),
  });
  expect(messages[0]?.idempotencyKey).toBeTruthy();
  expect(messages[1]?.idempotencyKey).toBe(messages[0]?.idempotencyKey);
  send.mockRejectedValueOnce(new Error("private provider error"));
  const failed = await deliver(staff, orderId);
  expect(failed.status).toBe(500);
  expect(JSON.stringify(await failed.json())).not.toContain("private provider error");
  expect((await deliver(staff, orderId)).status).toBe(200);
});

it("blocks disabled receipt channels without altering the sale", async () => {
  const orderId = await sale("shopper@example.test");
  const read = await op("tancommerceGetPosStoreSettings", { token: staff });
  const value = z
    .object({ result: z.object({ settings: z.object({}).passthrough(), version: z.string() }) })
    .parse(await read.json()).result;
  const saved = await op("tancommerceSavePosStoreSettings", {
    token: staff,
    method: "POST",
    input: {
      settings: { ...value.settings, receiptPolicy: { email: false, print: false } },
      expectedVersion: value.version,
    },
  });
  expect(saved.status).toBe(200);
  expect(
    (
      await op("tancommerceGetPosOrderReceipt", {
        token: staff,
        input: { locationId: "store-us", orderId },
      })
    ).status,
  ).toBe(409);
  expect((await deliver(staff, orderId)).status).toBe(409);
  expect((await list(staff, "store-us")).status).toBe(200);
});
