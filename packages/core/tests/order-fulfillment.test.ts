import { publicContext } from "@tanstack/cms-core/server";
import { commitDocument, getStorage } from "@tanstack/cms-core/server";
import type { CmsOpContext } from "@tanstack/cms-core";
import { expect, it } from "vite-plus/test";
import { context } from "./checkout-fixture.ts";
import { orderAdministrationOps } from "../src/order-administration-ops.ts";

const staff = (): CmsOpContext => ({
  actor: "api",
  request: new Request("https://store.example.test"),
  access: publicContext(),
  session: {
    isAuthenticated: true,
    isAdmin: true,
    role: "admin",
    user: { id: "staff", email: "staff@example.test" },
    permissions: ["content.read", "content.publish"],
  },
});
const structuredLineDetails = {
  bundle: { components: [{ sku: "lid", quantity: 2 }], optional: false },
  options: [0, null, { label: "Blue", value: ["matte"] }],
};
async function seed(
  id: string,
  options: {
    marketplace?: boolean;
    payment?: string;
    orderQuantity?: number;
    extensionDetails?: boolean;
  } = {},
) {
  const payment = options.payment ?? "paid";
  await commitDocument(
    "order",
    id,
    {
      orderNumber: id,
      checkoutAttemptId: id,
      amount: 4600,
      currency: "USD",
      items: [
        {
          variantId: "mug-blue",
          quantity: options.orderQuantity ?? 2,
          unitAmount: 2300,
          ...(options.extensionDetails ? { extensionDetails: structuredLineDetails } : null),
        },
      ],
      status: "processing",
      paymentStatus: payment,
      fulfillmentStatus: "ready",
      published: false,
    },
    { ctx: context },
  );
  await commitDocument(
    "checkout_attempt",
    id,
    {
      cartKey: "cart:shopper",
      expiresAt: Date.now() + 60_000,
      variantIds: ["mug-blue"],
      quote: {
        version: "a".repeat(64),
        currency: "USD",
        subtotal: 4600,
        payableAmount: 4600,
        items: [{ variantId: "mug-blue", quantity: 2 }],
      },
      paymentStatus: payment === "paid" ? "paid" : "pending",
      reservationState: "consumed",
      completedEffects: ["payment", "order", "reservation"],
      published: false,
      ...(options.marketplace ? { marketplaceEnabled: true } : null),
    },
    { ctx: context },
  );
}
function operations(allow = true) {
  return orderAdministrationOps({
    authorize: async () => allow,
    listAuthorizedOrders: async () => ({ orderIds: [], nextCursor: null }),
  });
}
function record(allow = true) {
  const op = operations(allow).find(
    ({ name }) => name === "tancommerceRecordAdminOrderFulfillment",
  );
  if (!op || op.name !== "tancommerceRecordAdminOrderFulfillment") {
    throw new Error("Missing operation");
  }
  return op;
}
const first = "00000000-0000-4000-8000-000000000001";
const second = "00000000-0000-4000-8000-000000000002";
it("records partial quantities and completes only when all units are fulfilled", async () => {
  const orderId = "partial-fulfillment";
  await seed(orderId);
  const input = {
    orderId,
    requestId: first,
    lines: [{ variantId: "mug-blue", quantity: 1 }],
    tracking: { carrier: "Carrier", number: "123", url: "https://carrier.example.test/123" },
  };
  const result = await record().run(input, staff());
  expect(result).toMatchObject({
    status: "recorded",
    complete: false,
    record: { requestId: first },
  });
  await expect(record().run(input, staff())).resolves.toMatchObject({
    status: "recorded",
    complete: false,
  });
  await expect(
    record().run({ ...input, lines: [{ variantId: "mug-blue", quantity: 2 }] }, staff()),
  ).rejects.toThrow("identity was reused");
  await expect(
    record().run(
      { ...input, requestId: second, lines: [{ variantId: "mug-blue", quantity: 2 }] },
      staff(),
    ),
  ).rejects.toThrow("exceeds");
  await expect(operations()[2].run({ orderId }, staff())).rejects.toThrow("remaining fulfillment");
  await expect(record().run({ ...input, requestId: second }, staff())).resolves.toMatchObject({
    complete: true,
  });
  await expect(operations()[1].run({ orderId }, staff())).resolves.toMatchObject({
    status: "fulfilled",
    fulfillments: [{ requestId: first }, { requestId: second }],
  });
  const stored = await (await getStorage()).getDocument("order", orderId);
  expect(stored?.doc.status).toBe("fulfilled");
  expect(stored?.doc.completedAt).toBeTruthy();
});
it("denies unauthorized, unpaid and marketplace requests without writing", async () => {
  const input = {
    orderId: "partial-denied",
    requestId: first,
    lines: [{ variantId: "mug-blue", quantity: 1 }],
  };
  await seed(input.orderId);
  await expect(record(false).run(input, staff())).rejects.toThrow("not found");
  const viewer = staff();
  viewer.session.permissions = ["content.read"];
  await expect(record().run(input, viewer)).rejects.toThrow("publish permission");
  await seed("partial-unpaid", { payment: "unpaid" });
  await seed("partial-marketplace", { marketplace: true });
  await expect(record().run({ ...input, orderId: "partial-unpaid" }, staff())).rejects.toThrow(
    "not eligible",
  );
  await expect(record().run({ ...input, orderId: "partial-marketplace" }, staff())).rejects.toThrow(
    "Marketplace",
  );
  const stored = await (await getStorage()).getDocument("order", input.orderId);
  expect(stored?.doc.fulfillmentLedger).toEqual({});
});
it("serializes competing records and rejects invalid tracking", async () => {
  const orderId = "partial-race";
  await seed(orderId);
  const input = { orderId, requestId: first, lines: [{ variantId: "mug-blue", quantity: 2 }] };
  await expect(
    record().run(
      { ...input, tracking: { carrier: "C", number: "1", url: "http://insecure.test" } },
      staff(),
    ),
  ).rejects.toThrow();
  const outcomes = await Promise.allSettled([
    record().run(input, staff()),
    record().run({ ...input, requestId: second }, staff()),
  ]);
  expect(outcomes.filter((result) => result.status === "fulfilled")).toHaveLength(1);
  expect(outcomes.filter((result) => result.status === "rejected")).toHaveLength(1);
});

it("rejects foreign variants, duplicate lines and mismatched checkout snapshots", async () => {
  const orderId = "partial-invalid-lines";
  await seed(orderId);
  const input = { orderId, requestId: first, lines: [{ variantId: "foreign", quantity: 1 }] };
  await expect(record().run(input, staff())).rejects.toThrow("exceeds");
  await expect(
    record().run(
      {
        ...input,
        lines: [
          { variantId: "mug-blue", quantity: 1 },
          { variantId: "mug-blue", quantity: 1 },
        ],
      },
      staff(),
    ),
  ).rejects.toThrow();
  await seed("partial-mismatch", { orderQuantity: 3 });
  await expect(
    record().run(
      { ...input, orderId: "partial-mismatch", lines: [{ variantId: "mug-blue", quantity: 1 }] },
      staff(),
    ),
  ).rejects.toThrow("unavailable");
  const stored = await (await getStorage()).getDocument("order", orderId);
  expect(stored?.doc.fulfillmentLedger).toEqual({});
});

it("voids a local fulfillment once and restores only its recorded quantity", async () => {
  const orderId = "void-fulfillment";
  await seed(orderId);
  const input = { orderId, requestId: first, lines: [{ variantId: "mug-blue", quantity: 2 }] };
  await expect(record().run(input, staff())).resolves.toMatchObject({ complete: true });
  const op = operations().find(({ name }) => name === "tancommerceVoidAdminOrderFulfillment");
  if (!op || op.name !== "tancommerceVoidAdminOrderFulfillment") {
    throw new Error("Missing void operation");
  }
  const request = { orderId, fulfillmentId: first, requestId: second };
  await expect(op.run(request, staff())).resolves.toMatchObject({
    status: "voided",
    record: { voided: { requestId: second } },
  });
  await expect(op.run(request, staff())).resolves.toMatchObject({ status: "voided" });
  await expect(record().run(input, staff())).rejects.toThrow("voided");
  const stored = await (await getStorage()).getDocument("order", orderId);
  expect(stored?.doc.status).toBe("processing");
  await expect(
    record().run({ ...input, requestId: "00000000-0000-4000-8000-000000000003" }, staff()),
  ).resolves.toMatchObject({ complete: true });
});

const findVoid = (allow: boolean) => {
  const op = operations(allow).find(({ name }) => name === "tancommerceVoidAdminOrderFulfillment");
  if (!op || op.name !== "tancommerceVoidAdminOrderFulfillment") {
    throw new Error("Missing void operation");
  }
  return op;
};

it("denies voids without the order grant and rejects reused request identities", async () => {
  const orderId = "void-denied";
  await seed(orderId);
  await record().run(
    { orderId, requestId: first, lines: [{ variantId: "mug-blue", quantity: 1 }] },
    staff(),
  );
  const request = { orderId, fulfillmentId: first, requestId: second };
  await expect(findVoid(false).run(request, staff())).rejects.toThrow("not found");
  await expect(findVoid(true).run({ ...request, requestId: first }, staff())).rejects.toThrow(
    "reused",
  );
  const viewer = staff();
  viewer.session.permissions = ["content.read"];
  await expect(findVoid(true).run(request, viewer)).rejects.toThrow("publish permission");
});

it("preserves structured extension line details through fulfillment and void", async () => {
  const orderId = "structured-fulfillment";
  await seed(orderId, { extensionDetails: true });
  const storage = await getStorage();
  const before = await storage.getDocument("order", orderId);
  const input = { orderId, requestId: first, lines: [{ variantId: "mug-blue", quantity: 1 }] };
  await expect(record().run(input, staff())).resolves.toMatchObject({ complete: false });
  expect((await storage.getDocument("order", orderId))?.doc.items).toEqual(before?.doc.items);
  await expect(record().run({ ...input, requestId: second }, staff())).resolves.toMatchObject({
    complete: true,
  });
  expect((await storage.getDocument("order", orderId))?.doc.items).toEqual(before?.doc.items);
  await expect(
    findVoid(true).run(
      {
        orderId,
        fulfillmentId: first,
        requestId: "00000000-0000-4000-8000-000000000003",
      },
      staff(),
    ),
  ).resolves.toMatchObject({ status: "voided" });
  const after = await storage.getDocument("order", orderId);
  expect(after?.doc.items).toEqual(before?.doc.items);
  expect(after?.doc).toMatchObject({ amount: 4600, currency: "USD", status: "processing" });
});
