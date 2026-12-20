import { commitDocument, publicContext } from "@tanstack/cms-core/server";
import { accessContext, getAs, listAs } from "@tanstack/cms-core/server";
import type { CmsOpContext } from "@tanstack/cms-core";
import { expect, it, vi } from "vite-plus/test";
import { createCartOps } from "../src/cart.ts";
import { orderAdministrationOps } from "../src/order-administration-ops.ts";
import { context } from "./checkout-fixture.ts";

type OrderOverrides = Partial<{
  checkoutAttemptId: string;
  placedAt: string;
  orderNumber: string;
  customerEmail: string;
  amount: number;
  currency: string;
  items: Array<{
    variantId: string;
    quantity: number;
    backorderedQuantity?: number;
    unitAmount: number;
  }>;
  status:
    | "pending"
    | "on-hold"
    | "processing"
    | "paid"
    | "fulfilled"
    | "cancelled"
    | "refunded"
    | "partially_refunded";
  paymentStatus:
    | "unpaid"
    | "authorized"
    | "paid"
    | "no_payment_required"
    | "failed"
    | "refunded"
    | "partially_refunded";
  fulfillmentStatus: "ready" | "exception";
}>;

const operationNames = (ops: ReturnType<typeof createCartOps>) => ops.map(({ name }) => name);

const order = (id: string, overrides: OrderOverrides = {}) =>
  commitDocument(
    "order",
    id,
    {
      checkoutAttemptId: `checkout-${id}`,
      placedAt: new Date().toISOString(),
      orderNumber: `TC-${id}`,
      customerEmail: `${id}@example.test`,
      amount: 4600,
      currency: "USD",
      items: [{ variantId: "mug-blue", quantity: 2, unitAmount: 2300 }],
      stripePaymentIntentId: `pi_private_${id}`,
      providerPaymentKey: `provider_private_${id}`,
      providerPaymentIdentity: { account: `acct_private_${id}` },
      status: "processing",
      paymentStatus: "paid",
      fulfillmentStatus: "ready",
      published: false,
      ...overrides,
    },
    { ctx: context },
  );

type CheckoutAttemptOverrides = Partial<{
  paymentStatus: "pending" | "paid" | "failed" | "expired" | "no_payment_required";
  reservationState: "held" | "released" | "consumed";
  marketplaceEnabled: boolean;
  subtotal: number;
  payableAmount: number;
  variantId: string;
  quantity: number;
}>;

const checkoutAttempt = (id: string, overrides: CheckoutAttemptOverrides = {}) =>
  commitDocument(
    "checkout_attempt",
    id,
    {
      cartKey: "cart:shopper",
      expiresAt: Date.now() + 60_000,
      variantIds: [overrides.variantId ?? "mug-blue"],
      quote: {
        version: "a".repeat(64),
        currency: "USD",
        subtotal: overrides.subtotal ?? 4600,
        payableAmount: overrides.payableAmount ?? 4600,
        items: [
          { variantId: overrides.variantId ?? "mug-blue", quantity: overrides.quantity ?? 2 },
        ],
      },
      paymentStatus: "paid",
      reservationState: "consumed",
      completedEffects: ["payment", "order", "reservation"],
      published: false,
      ...overrides,
    },
    { ctx: context },
  );

function staffContext(): CmsOpContext {
  return {
    actor: "api",
    request: new Request("https://store.example.test"),
    access: publicContext(),
    session: {
      isAuthenticated: true,
      isAdmin: true,
      role: "admin",
      user: { id: "staff-1" },
      permissions: ["content.read"],
    },
  };
}

it("registers staff order operations only when host authorization is configured", () => {
  const absent = operationNames(createCartOps("tancommerce", () => null, true));
  const configured = operationNames(
    createCartOps("tancommerce", () => null, true, undefined, {
      orderAdministration: {
        authorize: async () => true,
        listAuthorizedOrders: async () => ({ orderIds: [], nextCursor: null }),
      },
    }),
  );

  expect(absent).not.toContain("tancommerceListAdminOrders");
  expect(absent).not.toContain("tancommerceGetAdminOrder");
  expect(absent).not.toContain("tancommerceMarkAdminOrderFulfilled");
  expect(absent).not.toContain("tancommerceListAdminOrderNotes");
  expect(absent).not.toContain("tancommerceAddAdminOrderNote");
  expect(absent).not.toContain("tancommerceListAdminCustomerOrderNotes");
  expect(absent).not.toContain("tancommerceAddAdminCustomerOrderNote");
  expect(configured).toContain("tancommerceListAdminOrders");
  expect(configured).toContain("tancommerceGetAdminOrder");
  expect(configured).toContain("tancommerceMarkAdminOrderFulfilled");
  expect(configured).toContain("tancommerceListAdminOrderNotes");
  expect(configured).toContain("tancommerceAddAdminOrderNote");
  expect(configured).toContain("tancommerceListAdminCustomerOrderNotes");
  expect(configured).toContain("tancommerceAddAdminCustomerOrderNote");
});

it("stores private staff notes and returns them only through an authorized order operation", async () => {
  await order("order-with-notes");
  const authorize = vi.fn(
    async ({ orderId }: { orderId: string }) => orderId === "order-with-notes",
  );
  const operations = orderAdministrationOps({
    authorize,
    listAuthorizedOrders: async () => ({ orderIds: [], nextCursor: null }),
  });
  const listNotes = operations[3];
  const addNote = operations[4];
  const staff = staffContext();
  staff.session.permissions.push("content.publish");
  const requestId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

  await expect(
    addNote.run(
      { orderId: "order-with-notes", requestId, note: "  Call before dispatch.  " },
      staff,
    ),
  ).resolves.toMatchObject({
    status: "added",
    note: {
      orderId: "order-with-notes",
      authorId: "staff-1",
      note: "Call before dispatch.",
      createdAt: expect.any(String),
    },
  });
  const notes = await listNotes.run({ orderId: "order-with-notes" }, staff);
  expect(notes).toMatchObject({
    items: [
      {
        orderId: "order-with-notes",
        authorId: "staff-1",
        note: "Call before dispatch.",
        createdAt: expect.any(String),
      },
    ],
    nextCursor: null,
  });
  const persistedNote = (await listAs(context, { collection: "order_note" })).items[0];
  expect(persistedNote).toBeDefined();
  const cmsStaff = accessContext({
    mode: "edit",
    session: {
      isAuthenticated: true,
      isAdmin: true,
      role: "admin",
      user: { id: "staff-1" },
      permissions: ["content.read", "content.write", "content.publish"],
    },
  });
  expect(await getAs(cmsStaff, { collection: "order_note", id: persistedNote.id })).toBeNull();
  expect((await listAs(cmsStaff, { collection: "order_note" })).items).toHaveLength(0);
  expect(
    await getAs(publicContext(), { collection: "order_note", id: persistedNote.id }),
  ).toBeNull();
  expect((await listAs(publicContext(), { collection: "order_note" })).items).toHaveLength(0);
  await expect(
    commitDocument(
      "order_note",
      "public-order-note",
      {
        orderId: "order-with-notes",
        authorId: "staff-1",
        note: "Must stay private.",
        createdAt: new Date().toISOString(),
        noteSortKey: `${new Date().toISOString()}#${"f".repeat(64)}`,
        published: true,
      },
      { ctx: context },
    ),
  ).rejects.toThrow("Order notes must remain unpublished.");
  expect(authorize).toHaveBeenCalledTimes(2);
});

it("makes order note creation idempotent and rejects a changed replay payload", async () => {
  await order("order-note-replay");
  const operations = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders: async () => ({ orderIds: [], nextCursor: null }),
  });
  const addNote = operations[4];
  const staff = staffContext();
  staff.session.permissions.push("content.publish");
  const input = {
    orderId: "order-note-replay",
    requestId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
    note: "Packing instructions confirmed.",
  };

  await expect(addNote.run(input, staff)).resolves.toMatchObject({ status: "added" });
  await expect(addNote.run(input, staff)).resolves.toMatchObject({ status: "already_added" });
  await expect(addNote.run({ ...input, note: "Different instructions." }, staff)).rejects.toThrow(
    "request ID was already used",
  );
  const raceInput = {
    ...input,
    requestId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
    note: "Concurrent retry note.",
  };
  const concurrent = await Promise.all([
    addNote.run(raceInput, staff),
    addNote.run(raceInput, staff),
  ]);
  expect(concurrent.map(({ status }) => status).sort()).toEqual(["added", "already_added"]);
  const listNotes = operations[3];
  await expect(listNotes.run({ orderId: "order-note-replay" }, staff)).resolves.toMatchObject({
    items: expect.arrayContaining([
      expect.objectContaining({ note: "Packing instructions confirmed." }),
      expect.objectContaining({ note: "Concurrent retry note." }),
    ]),
  });
});

it("uses a stable keyset cursor when newer private notes are added between pages", async () => {
  await order("order-note-pages");
  const operations = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders: async () => ({ orderIds: [], nextCursor: null }),
  });
  const listNotes = operations[3];
  const addNote = operations[4];
  const staff = staffContext();
  staff.session.permissions.push("content.publish");

  await addNote.run(
    {
      orderId: "order-note-pages",
      requestId: "11111111-1111-4111-8111-111111111111",
      note: "Older note.",
    },
    staff,
  );
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 5);
  });
  await addNote.run(
    {
      orderId: "order-note-pages",
      requestId: "22222222-2222-4222-8222-222222222222",
      note: "Newest note before paging.",
    },
    staff,
  );
  const firstPage = await listNotes.run({ orderId: "order-note-pages", limit: 1 }, staff);
  expect(firstPage.items).toHaveLength(1);
  expect(firstPage.items[0]?.note).toBe("Newest note before paging.");
  expect(firstPage.nextCursor).toMatch(/^\d{4}-\d{2}-\d{2}T/);

  await new Promise<void>((resolve) => {
    setTimeout(resolve, 5);
  });
  await addNote.run(
    {
      orderId: "order-note-pages",
      requestId: "33333333-3333-4333-8333-333333333333",
      note: "Added while paging.",
    },
    staff,
  );
  const secondPage = await listNotes.run(
    { orderId: "order-note-pages", limit: 1, cursor: firstPage.nextCursor ?? undefined },
    staff,
  );
  expect(secondPage.items.map(({ note }) => note)).toEqual(["Older note."]);
  expect(secondPage.nextCursor).toBeNull();
});

it("hides order notes from unauthorized staff and requires publish permission to add one", async () => {
  await order("order-private-note");
  const operations = orderAdministrationOps({
    authorize: async ({ session }) => session.user?.id === "staff-1",
    listAuthorizedOrders: async () => ({ orderIds: [], nextCursor: null }),
  });
  const listNotes = operations[3];
  const addNote = operations[4];
  const staff = staffContext();
  const input = {
    orderId: "order-private-note",
    requestId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    note: "Internal only.",
  };

  await expect(addNote.run(input, staff)).rejects.toThrow("publish permission");
  staff.session.permissions.push("content.publish");
  await expect(addNote.run(input, staff)).resolves.toMatchObject({ status: "added" });
  const foreignStaff = {
    ...staff,
    session: { ...staff.session, user: { id: "staff-2" } },
  };
  await expect(listNotes.run({ orderId: "order-private-note" }, foreignStaff)).rejects.toThrow(
    "not found",
  );
  await expect(
    addNote.run({ ...input, requestId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" }, foreignStaff),
  ).rejects.toThrow("not found");
  await expect(
    listNotes.run({ orderId: "order-private-note" }, { ...staff, actor: "mcp" }),
  ).rejects.toThrow("access");
});

it("validates note length, UUID request IDs, and pagination bounds", async () => {
  const operations = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders: async () => ({ orderIds: [], nextCursor: null }),
  });
  const listNotes = operations[3];
  const addNote = operations[4];
  const staff = staffContext();
  staff.session.permissions.push("content.publish");

  await expect(
    addNote.run({ orderId: "order", requestId: "not-a-uuid", note: "A note" }, staff),
  ).rejects.toThrow("Invalid UUID");
  await expect(
    addNote.run(
      { orderId: "order", requestId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", note: "   " },
      staff,
    ),
  ).rejects.toThrow();
  await expect(
    addNote.run(
      {
        orderId: "order",
        requestId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        note: "n".repeat(5001),
      },
      staff,
    ),
  ).rejects.toThrow();
  await expect(listNotes.run({ orderId: "order", limit: 101 }, staff)).rejects.toThrow();
  await expect(listNotes.run({ orderId: "order", cursor: "invalid" }, staff)).rejects.toThrow();
});

it("lists only host-authorized orders with a redacted overview and validated filters", async () => {
  await order("order-owned");
  await order("order-foreign");
  const authorize = vi.fn(async ({ orderId }: { orderId: string }) => orderId === "order-owned");
  const listAuthorizedOrders = vi.fn(async () => ({
    orderIds: ["order-owned", "order-foreign"],
    nextCursor: "tenant-a:next",
  }));
  const [list] = orderAdministrationOps({ authorize, listAuthorizedOrders });

  const result = await list.run(
    { status: "processing", search: "TC-", cursor: "tenant-a:current", limit: 10 },
    staffContext(),
  );

  expect(listAuthorizedOrders).toHaveBeenCalledWith(
    expect.objectContaining({
      status: "processing",
      search: "TC-",
      cursor: "tenant-a:current",
      limit: 10,
    }),
  );
  expect(result).toEqual({
    items: [
      {
        orderId: "order-owned",
        orderNumber: "TC-order-owned",
        status: "processing",
        paymentStatus: "paid",
        fulfillmentStatus: "ready",
        amount: 4600,
        currency: "USD",
        itemCount: 1,
      },
    ],
    nextCursor: "tenant-a:next",
  });
  expect(JSON.stringify(result)).not.toContain("example.test");
  expect(JSON.stringify(result)).not.toContain("pi_private");
  expect(JSON.stringify(result)).not.toContain("provider_private");
  expect(JSON.stringify(result)).not.toContain("acct_private");
  expect(authorize).toHaveBeenCalledTimes(2);
});

it("reports authorized order and payment states for inclusive store-local dates", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-03-08T12:00:00.000Z"));
  await commitDocument(
    "store_settings",
    "time-zone",
    { key: "time_zone", valueJson: "America/New_York", published: false },
    { ctx: context },
  );
  await order("report-paid", { status: "fulfilled", paymentStatus: "paid" });
  await order("report-refunded", { status: "refunded", paymentStatus: "refunded" });
  await order("report-failed", { status: "cancelled", paymentStatus: "failed" });
  await order("report-foreign");

  const authorize = vi.fn(async ({ orderId }: { orderId: string }) => orderId !== "report-foreign");
  const listAuthorizedOrders = vi.fn(async ({ cursor }: { cursor?: string }) =>
    cursor
      ? { orderIds: ["report-failed"], nextCursor: null }
      : {
          orderIds: ["report-paid", "report-refunded", "report-foreign"],
          nextCursor: "tenant:page-2",
        },
  );
  const operations = orderAdministrationOps({ authorize, listAuthorizedOrders });
  const report = operations[7];

  const result = await report.run(
    { startDate: "2026-03-08", endDate: "2026-03-08" },
    staffContext(),
  );

  expect(listAuthorizedOrders).toHaveBeenCalledTimes(2);
  expect(listAuthorizedOrders).toHaveBeenNthCalledWith(
    1,
    expect.objectContaining({
      placedAtFrom: "2026-03-08T05:00:00.000Z",
      placedAtBefore: "2026-03-09T04:00:00.000Z",
      limit: 50,
    }),
  );
  expect(result).toEqual({
    startDate: "2026-03-08",
    endDate: "2026-03-08",
    timeZone: "America/New_York",
    orderCount: 3,
    byStatus: [
      { status: "pending", count: 0 },
      { status: "on-hold", count: 0 },
      { status: "processing", count: 0 },
      { status: "paid", count: 0 },
      { status: "fulfilled", count: 1 },
      { status: "cancelled", count: 1 },
      { status: "refunded", count: 1 },
      { status: "partially_refunded", count: 0 },
    ],
    byPaymentStatus: [
      { paymentStatus: "unpaid", count: 0 },
      { paymentStatus: "authorized", count: 0 },
      { paymentStatus: "paid", count: 1 },
      { paymentStatus: "no_payment_required", count: 0 },
      { paymentStatus: "failed", count: 1 },
      { paymentStatus: "refunded", count: 1 },
      { paymentStatus: "partially_refunded", count: 0 },
    ],
  });
  expect(JSON.stringify(result)).not.toContain("report-paid");
  expect(JSON.stringify(result)).not.toContain("example.test");
  expect(JSON.stringify(result)).not.toContain("pi_private");
  expect(authorize).toHaveBeenCalledTimes(4);
  vi.useRealTimers();
});

it("rejects invalid order report date ranges and hides report data from unauthorized actors", async () => {
  const operations = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders: async () => ({ orderIds: [], nextCursor: null }),
  });
  const report = operations[7];
  const staff = staffContext();

  await expect(
    report.run({ startDate: "2026-03-09", endDate: "2026-03-08" }, staff),
  ).rejects.toThrow();
  await expect(
    report.run({ startDate: "2026-02-30", endDate: "2026-03-01" }, staff),
  ).rejects.toThrow();
  await expect(
    report.run({ startDate: "2026-03-08", endDate: "2026-03-08" }, { ...staff, actor: "mcp" }),
  ).rejects.toThrow("access");
});

it("keeps legacy orders readable and excludes their unknown placement date from reports", async () => {
  await commitDocument(
    "order",
    "legacy-report-order",
    {
      checkoutAttemptId: "legacy-report-checkout",
      orderNumber: "TC-LEGACY",
      amount: 4600,
      currency: "USD",
      items: [{ variantId: "mug-blue", quantity: 2, unitAmount: 2300 }],
      status: "processing",
      paymentStatus: "paid",
      fulfillmentStatus: "ready",
      published: false,
    },
    { ctx: context },
  );
  const operations = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders: async () => ({ orderIds: ["legacy-report-order"], nextCursor: null }),
  });
  await expect(
    operations[1].run({ orderId: "legacy-report-order" }, staffContext()),
  ).resolves.toMatchObject({ orderNumber: "TC-LEGACY" });

  const report = operations[7];
  await expect(
    report.run({ startDate: "2026-03-08", endDate: "2026-03-08" }, staffContext()),
  ).rejects.toThrow("placement time is unavailable");
});

it("reads an order detail only after rechecking host authorization in its storage transaction", async () => {
  await order("order-owned", {
    items: [{ variantId: "mug-blue", quantity: 2, backorderedQuantity: 1, unitAmount: 2300 }],
  });
  const authorize = vi.fn(async ({ orderId }: { orderId: string }) => orderId === "order-owned");
  const [, get] = orderAdministrationOps({
    authorize,
    listAuthorizedOrders: async () => ({ orderIds: [], nextCursor: null }),
  });

  const result = await get.run({ orderId: "order-owned" }, staffContext());

  expect(result).toEqual({
    orderId: "order-owned",
    orderNumber: "TC-order-owned",
    customerEmail: "order-owned@example.test",
    status: "processing",
    paymentStatus: "paid",
    fulfillmentStatus: "ready",
    amount: 4600,
    currency: "USD",
    itemCount: 1,
    items: [{ variantId: "mug-blue", quantity: 2, backorderedQuantity: 1, unitAmount: 2300 }],
  });
  expect(JSON.stringify(result)).not.toContain("pi_private");
  expect(JSON.stringify(result)).not.toContain("provider_private");
  expect(JSON.stringify(result)).not.toContain("acct_private");
  expect(authorize).toHaveBeenCalledOnce();
});

it("rejects non-staff sessions and hides foreign order existence", async () => {
  await order("order-foreign");
  const authorize = vi.fn(async () => false);
  const [list, get] = orderAdministrationOps({
    authorize,
    listAuthorizedOrders: async () => ({ orderIds: ["order-foreign"], nextCursor: null }),
  });
  const ctx = staffContext();

  for (const denied of [
    { ...ctx, actor: "mcp" as const },
    { ...ctx, request: undefined },
    { ...ctx, session: { ...ctx.session, isAuthenticated: false } },
    { ...ctx, session: { ...ctx.session, permissions: [] } },
    { ...ctx, session: { ...ctx.session, scope: { apiKeyId: "key-1" } } },
    { ...ctx, session: { ...ctx.session, agent: "review-agent" } },
    { ...ctx, session: { ...ctx.session, scope: { collections: ["product"] } } },
  ]) {
    await expect(list.run({}, denied)).rejects.toThrow("access");
    await expect(get.run({ orderId: "order-foreign" }, denied)).rejects.toThrow("access");
  }

  await expect(get.run({ orderId: "order-foreign" }, ctx)).rejects.toThrow("not found");
  expect(await list.run({}, ctx)).toEqual({ items: [], nextCursor: null });
});

it("fails closed on invalid host pages and sanitizes authorization failures", async () => {
  await order("order-hidden");
  const ctx = staffContext();
  const malformed = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders: async () => ({ orderIds: ["one", "one"], nextCursor: null }),
  })[0];
  await expect(malformed.run({}, ctx)).rejects.toThrow("unavailable");

  const rejected = orderAdministrationOps({
    authorize: async () => {
      throw new Error("private grant lookup token");
    },
    listAuthorizedOrders: async () => ({ orderIds: ["order-hidden"], nextCursor: null }),
  })[0];
  await expect(rejected.run({}, ctx)).rejects.toThrow("unavailable");
  await expect(rejected.run({}, ctx)).rejects.not.toThrow("private grant lookup token");
});

it("lists valid zero-total orders without inventing a provider payment", async () => {
  await order("order-free", {
    orderNumber: "TC-FREE",
    amount: 0,
    status: "fulfilled",
    paymentStatus: "no_payment_required",
    items: [{ variantId: "free-sample", quantity: 1, unitAmount: 0 }],
  });
  const [list] = orderAdministrationOps({
    authorize: async ({ orderId }) => orderId === "order-free",
    listAuthorizedOrders: async () => ({ orderIds: ["order-free"], nextCursor: null }),
  });

  await expect(list.run({}, staffContext())).resolves.toEqual({
    items: [
      {
        orderId: "order-free",
        orderNumber: "TC-FREE",
        status: "fulfilled",
        paymentStatus: "no_payment_required",
        fulfillmentStatus: "ready",
        amount: 0,
        currency: "USD",
        itemCount: 1,
      },
    ],
    nextCursor: null,
  });
});

it("lets authorized staff complete a paid single-store order exactly once", async () => {
  await order("order-complete", { checkoutAttemptId: "order-complete" });
  await checkoutAttempt("order-complete");
  const operations = orderAdministrationOps({
    authorize: async ({ orderId }) => orderId === "order-complete",
    listAuthorizedOrders: async () => ({ orderIds: [], nextCursor: null }),
  });
  const markFulfilled = operations[2];

  const staff = staffContext();
  staff.session.permissions.push("content.publish");
  await expect(markFulfilled.run({ orderId: "order-complete" }, staff)).resolves.toEqual({
    status: "fulfilled",
  });
  await expect(markFulfilled.run({ orderId: "order-complete" }, staff)).resolves.toEqual({
    status: "already_fulfilled",
  });

  const [, read] = operations;
  await expect(read.run({ orderId: "order-complete" }, staff)).resolves.toMatchObject({
    status: "fulfilled",
    paymentStatus: "paid",
  });
});

it("lets authorized staff complete an eligible no-payment-required order", async () => {
  await order("order-complete-free", {
    checkoutAttemptId: "order-complete-free",
    amount: 0,
    status: "processing",
    paymentStatus: "no_payment_required",
    items: [{ variantId: "free-sample", quantity: 1, unitAmount: 0 }],
  });
  await checkoutAttempt("order-complete-free", {
    paymentStatus: "no_payment_required",
    subtotal: 0,
    payableAmount: 0,
    variantId: "free-sample",
    quantity: 1,
  });
  const operations = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders: async () => ({ orderIds: [], nextCursor: null }),
  });
  const staff = staffContext();
  staff.session.permissions.push("content.publish");

  await expect(operations[2].run({ orderId: "order-complete-free" }, staff)).resolves.toEqual({
    status: "fulfilled",
  });
});

it("serializes concurrent duplicate fulfillment requests", async () => {
  await order("order-complete-race", { checkoutAttemptId: "order-complete-race" });
  await checkoutAttempt("order-complete-race");
  const operations = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders: async () => ({ orderIds: [], nextCursor: null }),
  });
  const staff = staffContext();
  staff.session.permissions.push("content.publish");

  const outcomes = await Promise.all([
    operations[2].run({ orderId: "order-complete-race" }, staff),
    operations[2].run({ orderId: "order-complete-race" }, staff),
  ]);

  expect(outcomes.map(({ status }) => status).sort()).toEqual(["already_fulfilled", "fulfilled"]);
  await expect(operations[1].run({ orderId: "order-complete-race" }, staff)).resolves.toMatchObject(
    { status: "fulfilled", paymentStatus: "paid" },
  );
});

it("requires the CMS publish permission before staff can complete an order", async () => {
  await order("order-no-publish", { checkoutAttemptId: "order-no-publish" });
  await checkoutAttempt("order-no-publish");
  const operations = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders: async () => ({ orderIds: [], nextCursor: null }),
  });
  const staff = staffContext();

  await expect(operations[2].run({ orderId: "order-no-publish" }, staff)).rejects.toThrow(
    "publish permission",
  );
  await expect(operations[1].run({ orderId: "order-no-publish" }, staff)).resolves.toMatchObject({
    status: "processing",
  });
});

it("hides orders outside the host grant when staff requests fulfillment", async () => {
  await order("order-hidden-completion", { checkoutAttemptId: "order-hidden-completion" });
  await checkoutAttempt("order-hidden-completion");
  const operations = orderAdministrationOps({
    authorize: async () => false,
    listAuthorizedOrders: async () => ({ orderIds: [], nextCursor: null }),
  });
  const staff = staffContext();
  staff.session.permissions.push("content.publish");

  await expect(operations[2].run({ orderId: "order-hidden-completion" }, staff)).rejects.toThrow(
    "not found",
  );
});

it("rejects unpaid or marketplace orders from the single-store completion operation", async () => {
  await order("order-unpaid", {
    checkoutAttemptId: "order-unpaid",
    status: "on-hold",
    paymentStatus: "unpaid",
  });
  await checkoutAttempt("order-unpaid", {
    paymentStatus: "pending",
    reservationState: "held",
  });
  await order("order-marketplace", { checkoutAttemptId: "order-marketplace" });
  await checkoutAttempt("order-marketplace", { marketplaceEnabled: true });
  await order("order-exception", {
    checkoutAttemptId: "order-exception",
    fulfillmentStatus: "exception",
  });
  await checkoutAttempt("order-exception");
  await order("order-refunded", {
    checkoutAttemptId: "order-refunded",
    status: "refunded",
    paymentStatus: "refunded",
  });
  await checkoutAttempt("order-refunded");
  await order("order-cancelled", {
    checkoutAttemptId: "order-cancelled",
    status: "cancelled",
  });
  await checkoutAttempt("order-cancelled");
  const operations = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders: async () => ({ orderIds: [], nextCursor: null }),
  });
  const staff = staffContext();
  staff.session.permissions.push("content.publish");

  await expect(operations[2].run({ orderId: "order-unpaid" }, staff)).rejects.toThrow(
    "not eligible",
  );
  await expect(operations[2].run({ orderId: "order-marketplace" }, staff)).rejects.toThrow(
    "seller workflow",
  );
  await expect(operations[2].run({ orderId: "order-exception" }, staff)).rejects.toThrow(
    "not eligible",
  );
  await expect(operations[2].run({ orderId: "order-refunded" }, staff)).rejects.toThrow(
    "not eligible",
  );
  await expect(operations[2].run({ orderId: "order-cancelled" }, staff)).rejects.toThrow(
    "not eligible",
  );
  await expect(operations[1].run({ orderId: "order-unpaid" }, staff)).resolves.toMatchObject({
    status: "on-hold",
    paymentStatus: "unpaid",
  });
  await expect(operations[1].run({ orderId: "order-marketplace" }, staff)).resolves.toMatchObject({
    status: "processing",
  });
});
