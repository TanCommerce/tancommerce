import { commitDocument, getStorage, publicContext } from "@tanstack/cms-core/server";
import { accessContext, getAs, listAs } from "@tanstack/cms-core/server";
import type { CmsOpContext } from "@tanstack/cms-core";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import { createCartOps } from "../src/cart.ts";
import { downloadDeliveryEventCollection } from "../src/collections/index.ts";
import { productSalesReportCsvExportJobCollection } from "../src/collections/index.ts";
import {
  orderAdministrationOps,
  processDueProductSalesReportCsvExports,
} from "../src/order-administration-ops.ts";
import { orderRefundOps } from "../src/order-refund-ops.ts";
import { orderReferenceInput, readAuthorizedStoreOrder } from "../src/order-administration.ts";
import { setMailAdapter } from "../src/mail.ts";
import {
  STORE_WEEK_START_SETTING_ID,
  STORE_WEEK_START_SETTING_KEY,
} from "../src/store-calendar-schema.ts";
import { context, writeVariant } from "./checkout-fixture.ts";
import { reconcileOrders } from "../../../scripts/woocommerce-parity/reconcile-orders.mjs";
import { reconcileOrderFinancials } from "../../../scripts/woocommerce-parity/reconcile-order-financials.mjs";

const refundLedgerTestSchema = z.object({
  entries: z.array(z.object({ refundedAt: z.number().optional() })),
});

type OrderOverrides = Partial<{
  checkoutAttemptId: string;
  stripePaymentIntentId: string;
  offlineStoreKey: string;
  offlinePayment: unknown;
  placedAt: string;
  paidAt: string;
  completedAt: string;
  orderNumber: string;
  customerEmail: string;
  shopperKind: unknown;
  salesChannel: "online" | "pos";
  amount: number;
  currency: string;
  refundLedger: unknown;
  refundedAmount: number;
  marketplaceRefundedAmount: number;
  items: Array<{
    variantId: string;
    productId?: string;
    quantity: number;
    backorderedQuantity?: number;
    unitAmount: number;
    unitCostAmount?: number | null;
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
  pricingSnapshot: unknown;
}>;

it("resolves product report presets with the store time zone and week-start setting", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(new Date("2026-03-09T12:00:00.000Z"));
    await commitDocument(
      "store_settings",
      "time-zone",
      { key: "time_zone", valueJson: "America/New_York", published: false },
      { ctx: context },
    );
    await commitDocument(
      "store_settings",
      STORE_WEEK_START_SETTING_ID,
      { key: STORE_WEEK_START_SETTING_KEY, valueJson: "1", published: false },
      { ctx: context },
    );
    const listAuthorizedOrders = vi.fn(async () => ({ orderIds: [], nextCursor: null }));
    const operation = orderAdministrationOps({
      authorize: async () => true,
      listAuthorizedOrders,
    }).find(({ name }) => name === "tancommerceGetProductSalesReport");
    if (!operation || operation.name !== "tancommerceGetProductSalesReport") {
      throw new Error("Product sales report operation was not registered");
    }

    const report = await operation.run({ datePreset: "last_week" }, staffContext());

    expect(report).toMatchObject({
      startDate: "2026-03-02",
      endDate: "2026-03-08",
      timeZone: "America/New_York",
    });
    expect(listAuthorizedOrders).toHaveBeenCalledWith(
      expect.objectContaining({
        placedAtBefore: "2026-03-09T04:00:00.000Z",
      }),
    );
    expect(listAuthorizedOrders).not.toHaveBeenCalledWith(
      expect.objectContaining({ placedAtFrom: expect.anything() }),
    );
  } finally {
    vi.useRealTimers();
  }
});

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
      ...(overrides.offlineStoreKey ? { offlineStoreKey: overrides.offlineStoreKey } : null),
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
  stripeAccountId: string;
  stripeSessionId: string;
  stripeSessionOptions: unknown;
  subtotal: number;
  payableAmount: number;
  variantId: string;
  quantity: number;
  quote: unknown;
  completedEffects: unknown;
  shippingDestination: unknown;
  shippingStreet: unknown;
}>;

const checkoutAttempt = (id: string, overrides: CheckoutAttemptOverrides = {}) => {
  const { quote: savedQuote, ...documentOverrides } = overrides;
  return commitDocument(
    "checkout_attempt",
    id,
    {
      cartKey: "cart:shopper",
      expiresAt: Date.now() + 60_000,
      variantIds: [overrides.variantId ?? "mug-blue"],
      quote: savedQuote ?? {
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
      ...documentOverrides,
    },
    { ctx: context },
  );
};

const offlineReceipt = (
  orderId: string,
  overrides: Partial<{
    amount: number;
    method: "bank_transfer" | "cheque" | "cod";
    outcome: "cleared" | "collected";
  }> = {},
) => {
  const method = overrides.method ?? "bank_transfer";
  return commitDocument(
    "offline_payment_receipt",
    orderId,
    {
      orderId,
      checkoutAttemptId: orderId,
      method,
      outcome: overrides.outcome ?? (method === "cod" ? "collected" : "cleared"),
      amount: overrides.amount ?? 4600,
      currency: "USD",
      actorId: "staff-1",
      recordedAt: new Date().toISOString(),
      requestId: "00000000-0000-4000-8000-000000000001",
      published: false,
    },
    { ctx: context },
  );
};

const offlinePaymentSnapshot = (method: "bank_transfer" | "cheque" | "cod" = "bank_transfer") => ({
  method,
  title:
    method === "bank_transfer"
      ? "Bank transfer"
      : method === "cheque"
        ? "Cheque"
        : "Cash on delivery",
  description: "Pay by bank transfer.",
  instructions: "Transfer the exact order amount to the listed account.",
  ...(method === "bank_transfer"
    ? {
        bankAccounts: [
          { accountName: "Example Store", accountNumber: "123456", bankName: "Example Bank" },
        ],
      }
    : null),
  settingsRevision: 1,
  dueAmount: 4600,
  currency: "USD",
});

function staffContext(): CmsOpContext {
  return {
    actor: "api",
    request: new Request("https://store.example.test"),
    access: publicContext(),
    session: {
      isAuthenticated: true,
      isAdmin: true,
      role: "admin",
      user: { id: "staff-1", email: "staff-1@example.test" },
      permissions: ["content.read"],
    },
  };
}

function staffEditContext(): CmsOpContext {
  const context = staffContext();
  return {
    ...context,
    access: accessContext({ session: context.session, mode: "edit" }),
  };
}

afterEach(() => {
  setMailAdapter(null);
});

it("registers staff order operations only when host authorization is configured", () => {
  const absent = operationNames(createCartOps("tancommerce", () => null, true));
  const configured = operationNames(
    createCartOps("tancommerce", () => null, true, undefined, {
      orderAdministration: {
        authorize: async () => true,
        listAuthorizedOrders: async () => ({ orderIds: [], nextCursor: null }),
      },
      orderRefunds: { authorize: async () => true },
    }),
  );

  expect(absent).not.toContain("tancommerceListAdminOrders");
  expect(absent).not.toContain("tancommerceGetAdminOrder");
  expect(absent).not.toContain("tancommerceMarkAdminOrderFulfilled");
  expect(absent).not.toContain("tancommerceListAdminOrderNotes");
  expect(absent).not.toContain("tancommerceAddAdminOrderNote");
  expect(absent).not.toContain("tancommerceListAdminCustomerOrderNotes");
  expect(absent).not.toContain("tancommerceAddAdminCustomerOrderNote");
  expect(absent).not.toContain("tancommerceRecordManualOrderRefund");
  expect(configured).toContain("tancommerceListAdminOrders");
  expect(configured).toContain("tancommerceGetAdminOrder");
  expect(configured).toContain("tancommerceMarkAdminOrderFulfilled");
  expect(configured).toContain("tancommerceListAdminOrderNotes");
  expect(configured).toContain("tancommerceAddAdminOrderNote");
  expect(configured).toContain("tancommerceListAdminCustomerOrderNotes");
  expect(configured).toContain("tancommerceAddAdminCustomerOrderNote");
  expect(configured).toContain("tancommerceRecordManualOrderRefund");
});

it("exposes a safe refund method and confirmed total in authorized order details", async () => {
  await checkoutAttempt("refund-surface-stripe-attempt", {
    stripeAccountId: "acct_refundsurface",
    stripeSessionId: "cs_test_refundsurface",
    stripeSessionOptions: { livemode: false },
  });
  await order("refund-surface-stripe", {
    checkoutAttemptId: "refund-surface-stripe-attempt",
    stripePaymentIntentId: "pi_refundsurfacestripe",
    refundedAmount: 900,
  });
  await checkoutAttempt("refund-surface-stripe-full-attempt", {
    stripeAccountId: "acct_refundsurfacefull",
    stripeSessionId: "cs_test_refundsurfacefull",
    stripeSessionOptions: { livemode: false },
  });
  await order("refund-surface-stripe-full", {
    checkoutAttemptId: "refund-surface-stripe-full-attempt",
    stripePaymentIntentId: "pi_refundsurfacefull",
    paymentStatus: "refunded",
    refundedAmount: 4600,
  });
  await checkoutAttempt("refund-surface-offline-attempt");
  await order("refund-surface-offline", {
    checkoutAttemptId: "refund-surface-offline-attempt",
    offlineStoreKey: "bank_transfer",
    offlinePayment: offlinePaymentSnapshot(),
  });
  await checkoutAttempt("refund-surface-marketplace-attempt", { marketplaceEnabled: true });
  await order("refund-surface-marketplace", {
    checkoutAttemptId: "refund-surface-marketplace-attempt",
  });

  const getOrder = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders: async () => ({ orderIds: [], nextCursor: null }),
  })[1];
  const staff = staffContext();
  const stripe = await getOrder.run({ orderId: "refund-surface-stripe" }, staff);
  const fullyRefundedStripe = await getOrder.run({ orderId: "refund-surface-stripe-full" }, staff);
  const offline = await getOrder.run({ orderId: "refund-surface-offline" }, staff);
  const marketplace = await getOrder.run({ orderId: "refund-surface-marketplace" }, staff);

  expect(stripe).toMatchObject({ refundMethod: "stripe", refundedAmount: 900 });
  expect(stripe).not.toHaveProperty("refundComponents");
  expect(fullyRefundedStripe).toMatchObject({
    refundMethod: "stripe",
    refundedAmount: 4600,
    paymentStatus: "refunded",
  });
  expect(offline).toMatchObject({
    refundMethod: "manual_offline",
    refundedAmount: 0,
    refundComponents: {
      required: false,
      items: [{ variantId: "mug-blue", quantity: 2, amount: 4600, taxAmount: 0 }],
      fees: [],
    },
  });
  expect(marketplace).toMatchObject({ refundMethod: "marketplace", refundedAmount: 0 });
  expect(JSON.stringify(stripe)).not.toContain("acct_refundsurface");
  expect(JSON.stringify(stripe)).not.toContain("cs_test_refundsurface");
  expect(JSON.stringify(stripe)).not.toContain("pi_private_refund-surface-stripe");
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
  expect(listAuthorizedOrders).not.toHaveBeenCalledWith(
    expect.objectContaining({ purpose: "analytics-report" }),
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
        refundedAmount: 0,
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
  await list.run({ sort: "recent", limit: 5 }, staffContext());
  expect(listAuthorizedOrders).toHaveBeenLastCalledWith(
    expect.objectContaining({ sort: "recent", limit: 5 }),
  );
  await expect(list.run({ sort: "recent", cursor: "old-page" }, staffContext())).rejects.toThrow();
});

it("rechecks staff filters after host discovery", async () => {
  await order("filter-legacy-paid");
  await order("filter-pos-paid", { salesChannel: "pos" });
  await order("filter-online-unpaid", { salesChannel: "online", paymentStatus: "unpaid" });
  const listAuthorizedOrders = vi.fn(async () => ({
    orderIds: ["filter-legacy-paid", "filter-pos-paid", "filter-online-unpaid"],
    nextCursor: null,
  }));
  const [list] = orderAdministrationOps({ authorize: async () => true, listAuthorizedOrders });
  const filters = { paymentStatus: "paid", salesChannel: "online" } as const;
  const result = await list.run(filters, staffContext());
  expect(listAuthorizedOrders).toHaveBeenCalledWith(expect.objectContaining(filters));
  expect(result).toMatchObject({
    items: [{ orderId: "filter-legacy-paid" }],
    nextCursor: null,
  });
});

it("filters authorized orders by local date and exact currency-specific minor units", async () => {
  await commitDocument(
    "store_settings",
    "time-zone",
    { key: "time_zone", valueJson: "America/New_York", published: false },
    { ctx: context },
  );
  await order("range-kwd", { placedAt: "2026-03-08T05:00:00.000Z", currency: "KWD", amount: 1250 });
  await order("range-currency", { placedAt: "2026-03-08T05:00:00.000Z", amount: 1250 });
  await order("range-amount", {
    placedAt: "2026-03-08T05:00:00.000Z",
    currency: "KWD",
    amount: 1251,
  });
  await order("range-before", {
    placedAt: "2026-03-08T04:59:59.999Z",
    currency: "KWD",
    amount: 1250,
  });
  await order("range-after", {
    placedAt: "2026-03-09T04:00:00.000Z",
    currency: "KWD",
    amount: 1250,
  });
  const listAuthorizedOrders = vi.fn(async () => ({
    orderIds: ["range-kwd", "range-currency", "range-amount", "range-before", "range-after"],
    nextCursor: null,
  }));
  const [list] = orderAdministrationOps({ authorize: async () => true, listAuthorizedOrders });
  await expect(
    list.run(
      {
        placedFrom: "2026-03-08",
        placedThrough: "2026-03-08",
        currency: "kwd",
        minTotal: "1.25",
        maxTotal: "1.250",
      },
      staffContext(),
    ),
  ).resolves.toMatchObject({ items: [{ orderId: "range-kwd" }], nextCursor: null });
  expect(listAuthorizedOrders).toHaveBeenCalledWith(
    expect.objectContaining({
      currency: "KWD",
      amountMin: 1250,
      amountMax: 1250,
      placedAtFrom: "2026-03-08T05:00:00.000Z",
      placedAtBefore: "2026-03-09T04:00:00.000Z",
    }),
  );
  await expect(list.run({ minTotal: "1.00" }, staffContext())).rejects.toThrow("Choose a currency");
  await expect(list.run({ currency: "JPY", minTotal: "1.1" }, staffContext())).rejects.toThrow(
    "precision",
  );
  await expect(
    list.run({ currency: "USD", minTotal: "3", maxTotal: "2" }, staffContext()),
  ).rejects.toThrow("range");
  await expect(
    list.run({ placedFrom: "2026-03-09", placedThrough: "2026-03-08" }, staffContext()),
  ).rejects.toThrow("range");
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
  await order("report-refunded", {
    status: "refunded",
    paymentStatus: "refunded",
    refundedAmount: 4600,
  });
  await order("report-partial", {
    status: "partially_refunded",
    paymentStatus: "partially_refunded",
    amount: 5000,
    refundedAmount: 1200,
  });
  await order("report-failed", { status: "cancelled", paymentStatus: "failed" });
  await order("report-eur", { amount: 2000, currency: "EUR" });
  await order("report-foreign");

  const authorize = vi.fn(async ({ orderId }: { orderId: string }) => orderId !== "report-foreign");
  const listAuthorizedOrders = vi.fn(async ({ cursor }: { cursor?: string }) =>
    cursor
      ? { orderIds: ["report-failed", "report-eur"], nextCursor: null }
      : {
          orderIds: ["report-paid", "report-refunded", "report-partial", "report-foreign"],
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
    orderCount: 5,
    byStatus: [
      { status: "pending", count: 0 },
      { status: "on-hold", count: 0 },
      { status: "processing", count: 1 },
      { status: "paid", count: 0 },
      { status: "fulfilled", count: 1 },
      { status: "cancelled", count: 1 },
      { status: "refunded", count: 1 },
      { status: "partially_refunded", count: 1 },
    ],
    byPaymentStatus: [
      { paymentStatus: "unpaid", count: 0 },
      { paymentStatus: "authorized", count: 0 },
      { paymentStatus: "paid", count: 2 },
      { paymentStatus: "no_payment_required", count: 0 },
      { paymentStatus: "failed", count: 1 },
      { paymentStatus: "refunded", count: 1 },
      { paymentStatus: "partially_refunded", count: 1 },
    ],
    orderMoneyByCurrency: [
      {
        currency: "EUR",
        orderTotalAmount: 2000,
        recordedRefundAmount: 0,
        netAfterRecordedRefunds: 2000,
        stripeDisputeLostAmount: 0,
        netAfterRefundsAndDisputes: 2000,
      },
      {
        currency: "USD",
        orderTotalAmount: 14_200,
        recordedRefundAmount: 5800,
        netAfterRecordedRefunds: 8400,
        stripeDisputeLostAmount: 0,
        netAfterRefundsAndDisputes: 8400,
      },
    ],
    shippingSummary: {
      startDate: "2026-03-08",
      endDate: "2026-03-08",
      timeZone: "America/New_York",
      dateBasis: "order_placement",
      refundsDateBasis: "original_order_placement",
      ordersIncluded: 4,
      ordersMissingShippingSnapshot: 4,
      ordersMissingRefundAllocation: 2,
      complete: false,
      byCurrency: [
        {
          currency: "EUR",
          shippingAmount: 0,
          recordedShippingRefundAmount: 0,
          netShippingAmount: 0,
        },
        {
          currency: "USD",
          shippingAmount: 0,
          recordedShippingRefundAmount: 0,
          netShippingAmount: 0,
        },
      ],
    },
  });
  expect(JSON.stringify(result)).not.toContain("report-paid");
  expect(JSON.stringify(result)).not.toContain("example.test");
  expect(JSON.stringify(result)).not.toContain("pi_private");
  expect(authorize).toHaveBeenCalledTimes(6);
  vi.useRealTimers();
});

it("rejects inconsistent refund records and unsafe aggregate order totals", async () => {
  await order("report-over-refund", {
    paymentStatus: "refunded",
    refundedAmount: 5000,
  });
  const overRefund = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders: async () => ({ orderIds: ["report-over-refund"], nextCursor: null }),
  })[7];
  await expect(
    overRefund.run(
      {
        startDate: new Date().toISOString().slice(0, 10),
        endDate: new Date().toISOString().slice(0, 10),
      },
      staffContext(),
    ),
  ).rejects.toThrow("refund totals exceed");

  await order("report-max", { amount: Number.MAX_SAFE_INTEGER });
  await order("report-one", { amount: 1 });
  const overflow = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders: async () => ({
      orderIds: ["report-max", "report-one"],
      nextCursor: null,
    }),
  })[7];
  const today = new Date().toISOString().slice(0, 10);
  await expect(overflow.run({ startDate: today, endDate: today }, staffContext())).rejects.toThrow(
    "money totals exceed",
  );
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

it("reports account and guest orders by store-local date without exposing customer identities", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-03-08T12:00:00.000Z"));
  await commitDocument(
    "store_settings",
    "time-zone",
    { key: "time_zone", valueJson: "America/New_York", published: false },
    { ctx: context },
  );
  await order("customer-report-account", {
    placedAt: "2026-03-08T05:00:00.000Z",
    shopperKind: "account",
    customerEmail: "repeat@example.test",
  });
  await order("customer-report-guest", {
    placedAt: "2026-03-09T03:59:59.999Z",
    status: "on-hold",
    paymentStatus: "authorized",
    shopperKind: "guest",
    customerEmail: "REPEAT@example.test",
  });
  await order("customer-report-legacy", { placedAt: "2026-03-08T15:00:00.000Z" });
  await order("customer-report-unknown", {
    placedAt: "2026-03-08T16:00:00.000Z",
    shopperKind: "unrecognized",
  });
  await order("customer-report-paid-excluded", { status: "paid", shopperKind: "account" });
  await order("customer-report-cancelled-excluded", {
    status: "cancelled",
    paymentStatus: "failed",
    shopperKind: "guest",
  });
  await order("customer-report-hidden", { shopperKind: "account" });

  const authorize = vi.fn(
    async ({ orderId }: { orderId: string }) => orderId !== "customer-report-hidden",
  );
  const listAuthorizedOrders = vi.fn(async () => ({
    orderIds: [
      "customer-report-account",
      "customer-report-guest",
      "customer-report-legacy",
      "customer-report-unknown",
      "customer-report-paid-excluded",
      "customer-report-cancelled-excluded",
      "customer-report-hidden",
    ],
    nextCursor: null,
  }));
  const operation = orderAdministrationOps({ authorize, listAuthorizedOrders })[12];
  expect(operation?.name).toBe("tancommerceGetCustomerOrdersReport");

  const result = await operation?.run(
    { startDate: "2026-03-08", endDate: "2026-03-08" },
    staffContext(),
  );
  expect(listAuthorizedOrders).toHaveBeenCalledWith(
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
    dateBasis: "order_placement",
    eligibleOrderStatuses: ["on-hold", "processing", "fulfilled"],
    ordersIncluded: 4,
    byShopperKind: { accountOrders: 1, guestOrders: 1, unclassifiedOrders: 2 },
    uniqueEmailAddresses: 3,
    ordersWithEmail: 4,
    byDate: [
      {
        date: "2026-03-08",
        accountOrders: 1,
        guestOrders: 1,
        unclassifiedOrders: 2,
        ordersWithEmail: 4,
        uniqueEmailAddresses: 3,
      },
    ],
    complete: false,
  });
  expect(authorize).toHaveBeenCalledTimes(7);
  expect(JSON.stringify(result)).not.toContain("customer-report-");
  expect(JSON.stringify(result)).not.toContain("example.test");
  expect(JSON.stringify(result)).not.toContain("pi_private");
  vi.useRealTimers();
});

it("rejects unauthorized and malformed customer order reports", async () => {
  const operations = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders: async () => ({
      orderIds: ["customer-report-duplicate"],
      nextCursor: null,
    }),
  });
  const operation = operations[12];
  const denied = staffContext();
  denied.session.permissions = [];
  await expect(
    operation?.run({ startDate: "2026-03-08", endDate: "2026-03-08" }, denied),
  ).rejects.toThrow("staff order access");

  const duplicate = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders: async () => ({
      orderIds: ["customer-report-duplicate", "customer-report-duplicate"],
      nextCursor: null,
    }),
  })[12];
  await expect(
    duplicate?.run({ startDate: "2026-03-08", endDate: "2026-03-08" }, staffContext()),
  ).rejects.toThrow("customer order report discovery is unavailable");

  let page = 0;
  const repeatedCursor = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders: async () => {
      page += 1;
      return { orderIds: ["customer-report-repeat"], nextCursor: "same-page" };
    },
  })[12];
  await expect(
    repeatedCursor.run({ startDate: "2026-03-08", endDate: "2026-03-08" }, staffContext()),
  ).rejects.toThrow("customer order report discovery is unavailable");
  expect(page).toBe(2);

  await order("customer-report-out-of-range", {
    placedAt: "2026-03-10T12:00:00.000Z",
    shopperKind: "guest",
  });
  const outOfRange = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders: async () => ({
      orderIds: ["customer-report-out-of-range"],
      nextCursor: null,
    }),
  })[12];
  await expect(
    outOfRange.run({ startDate: "2026-03-08", endDate: "2026-03-08" }, staffContext()),
  ).rejects.toThrow("customer order report discovery is unavailable");
});

it("returns staff-only customer aggregates from authorized order snapshots", async () => {
  await commitDocument(
    "store_settings",
    "time-zone",
    { key: "time_zone", valueJson: "UTC", published: false },
    { ctx: context },
  );
  await order("customer-analytics-account", {
    placedAt: "2026-03-08T10:00:00.000Z",
    shopperKind: "account",
    customerEmail: "Shopper@example.test",
    amount: 2001,
    refundedAmount: 1,
  });
  await order("customer-analytics-guest", {
    placedAt: "2026-03-08T11:00:00.000Z",
    shopperKind: "guest",
    customerEmail: "shopper@EXAMPLE.test",
    amount: 1000,
  });
  await order("customer-analytics-other-currency", {
    placedAt: "2026-03-08T12:00:00.000Z",
    shopperKind: "guest",
    customerEmail: "shopper@example.test",
    amount: 800,
    currency: "EUR",
  });
  await order("customer-analytics-hidden", {
    placedAt: "2026-03-08T13:00:00.000Z",
    customerEmail: "private@example.test",
  });

  const authorize = vi.fn(
    async ({ orderId }: { orderId: string }) => orderId !== "customer-analytics-hidden",
  );
  const listAuthorizedOrders = vi.fn(async () => ({
    orderIds: [
      "customer-analytics-account",
      "customer-analytics-guest",
      "customer-analytics-other-currency",
      "customer-analytics-hidden",
    ],
    nextCursor: null,
  }));
  const operation = orderAdministrationOps({ authorize, listAuthorizedOrders }).find(
    (candidate) => candidate.name === "tancommerceGetCustomersReport",
  );
  if (!operation || operation.name !== "tancommerceGetCustomersReport") {
    throw new Error("Customer analytics operation is unavailable.");
  }

  const result = await operation.run(
    {
      startDate: "2026-03-08",
      endDate: "2026-03-08",
      search: "SHOPPER",
      sortBy: "totalSpend",
      direction: "desc",
      limit: 1,
    },
    staffContext(),
  );
  expect(result).toMatchObject({
    identityBasis: "normalized_order_email",
    spendBasis: "order_amount_less_recorded_refunds",
    search: "SHOPPER",
    sortBy: "totalSpend",
    direction: "desc",
    limit: 1,
    nextCursor: "1",
    customerCount: 2,
    customers: [{ email: "shopper@example.test", currency: "EUR", orderCount: 1, totalSpend: 800 }],
  });
  expect(authorize).toHaveBeenCalledTimes(4);
  expect(JSON.stringify(result)).not.toContain("private@example.test");

  const denied = staffContext();
  denied.session.permissions = [];
  await expect(
    operation?.run({ startDate: "2026-03-08", endDate: "2026-03-08" }, denied),
  ).rejects.toThrow("staff order access");
});

it("rejects malformed customer analytics discovery without returning partial totals", async () => {
  const duplicate = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders: async () => ({
      orderIds: ["customer-analytics-duplicate", "customer-analytics-duplicate"],
      nextCursor: null,
    }),
  }).find((candidate) => candidate.name === "tancommerceGetCustomersReport");
  await expect(
    duplicate?.run({ startDate: "2026-03-08", endDate: "2026-03-08" }, staffContext()),
  ).rejects.toThrow("customer analytics discovery is unavailable");

  let page = 0;
  const repeatedCursor = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders: async () => {
      page += 1;
      return { orderIds: ["customer-analytics-page"], nextCursor: "same-page" };
    },
  }).find((candidate) => candidate.name === "tancommerceGetCustomersReport");
  await expect(
    repeatedCursor?.run({ startDate: "2026-03-08", endDate: "2026-03-08" }, staffContext()),
  ).rejects.toThrow("customer analytics discovery is unavailable");
  expect(page).toBe(2);
});

it("reports late single-store refund activity by ledger event date and separates provider outcomes", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-01-02T12:00:00.000Z"));
  await commitDocument(
    "store_settings",
    "time-zone",
    { key: "time_zone", valueJson: "America/Los_Angeles", published: false },
    { ctx: context },
  );
  await order("refund-report-old-order", {
    placedAt: "2022-05-12T10:00:00.000Z",
    status: "partially_refunded",
    paymentStatus: "partially_refunded",
    refundedAmount: 2500,
    refundLedger: {
      orderId: "refund-report-old-order",
      entries: [
        {
          requestId: "00000000-0000-4000-8000-000000000011",
          digest: "a".repeat(64),
          actor: "staff-1",
          amount: 2500,
          currency: "USD",
          method: "manual",
          externalReference: "bank-ref-11",
          status: "recorded",
          createdAt: Date.parse("2026-01-02T07:30:00.000Z"),
        },
        {
          requestId: "00000000-0000-4000-8000-000000000012",
          digest: "b".repeat(64),
          actor: "staff-1",
          amount: 150,
          currency: "USD",
          method: "stripe",
          providerStatus: "pending",
          status: "provider_pending",
          createdAt: Date.parse("2026-01-02T07:45:00.000Z"),
        },
      ],
    },
  });
  await order("refund-report-provider-unknown", {
    refundLedger: {
      orderId: "refund-report-provider-unknown",
      entries: [
        {
          requestId: "00000000-0000-4000-8000-000000000013",
          digest: "c".repeat(64),
          actor: "staff-1",
          amount: 300,
          currency: "USD",
          method: "stripe",
          providerStatus: "requires_action",
          status: "provider_unknown",
          createdAt: Date.parse("2026-01-02T07:50:00.000Z"),
        },
      ],
    },
  });
  await order("refund-report-marketplace", {
    paymentStatus: "refunded",
    marketplaceRefundedAmount: 4600,
  });

  const authorize = vi.fn(async () => true);
  const discoveryInputs: Array<{ placedAtFrom?: string; placedAtBefore?: string; limit?: number }> =
    [];
  const listAuthorizedOrders = vi.fn(
    async (input: { placedAtFrom?: string; placedAtBefore?: string; limit?: number }) => {
      discoveryInputs.push(input);
      return {
        orderIds: [
          "refund-report-old-order",
          "refund-report-provider-unknown",
          "refund-report-marketplace",
        ],
        nextCursor: null,
      };
    },
  );
  const operation = orderAdministrationOps({ authorize, listAuthorizedOrders }).find(
    ({ name }) => name === "tancommerceGetRefundActivityReport",
  );
  if (!operation || operation.name !== "tancommerceGetRefundActivityReport") {
    throw new Error("The refund activity report operation was not registered.");
  }

  const result = await operation.run(
    { startDate: "2026-01-01", endDate: "2026-01-01" },
    staffContext(),
  );
  expect(listAuthorizedOrders).toHaveBeenCalledWith(expect.objectContaining({ limit: 50 }));
  expect(discoveryInputs[0]).not.toHaveProperty("placedAtFrom");
  expect(discoveryInputs[0]).not.toHaveProperty("placedAtBefore");
  expect(result).toMatchObject({
    scope: "single_store_refund_ledger",
    ordersScanned: 3,
    marketplaceOrdersExcluded: 1,
    startDate: "2026-01-01",
    endDate: "2026-01-01",
    timeZone: "America/Los_Angeles",
    dateBasis: "refund_entry_created_at",
    recordedRefundCount: 1,
    providerOutcomesExcludedByStatus: {
      provider_pending: 1,
      provider_unknown: 1,
      provider_failed: 0,
    },
    totalsByCurrency: [{ currency: "USD", amount: 2500, refunds: 1 }],
    byDate: [{ date: "2026-01-01", currency: "USD", amount: 2500, refunds: 1 }],
  });
  expect(authorize).toHaveBeenCalledTimes(3);
  expect(JSON.stringify(result)).not.toContain("refund-report-");
  vi.useRealTimers();
});

it("fails closed for denied staff and inconsistent refund activity data", async () => {
  await order("refund-report-inconsistent", {
    refundedAmount: 1,
    refundLedger: { orderId: "refund-report-inconsistent", entries: [] },
  });
  const listAuthorizedOrders = vi.fn(async () => ({
    orderIds: ["refund-report-inconsistent"],
    nextCursor: null,
  }));
  const operation = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders,
  }).find(({ name }) => name === "tancommerceGetRefundActivityReport");
  if (!operation || operation.name !== "tancommerceGetRefundActivityReport") {
    throw new Error("The refund activity report operation was not registered.");
  }

  const denied = staffContext();
  denied.session.permissions = [];
  await expect(
    operation.run({ startDate: "2026-01-01", endDate: "2026-01-02" }, denied),
  ).rejects.toThrow("staff order access");
  await expect(
    operation.run({ startDate: "2026-01-01", endDate: "2026-01-02" }, staffContext()),
  ).rejects.toThrow("stored refund total is inconsistent");
});

it("reports saved order and refund tax by store-local date and host-authorized order scope", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-03-08T12:00:00.000Z"));
  await commitDocument(
    "store_settings",
    "time-zone",
    { key: "time_zone", valueJson: "America/New_York", published: false },
    { ctx: context },
  );
  const taxBreakdown = {
    lines: [
      { taxes: [{ rateId: "standard", amount: 230 }] },
      {
        taxes: [
          { rateId: "reduced", amount: 45 },
          { rateId: "unattributed", amount: 0 },
        ],
      },
    ],
    shipping: { taxes: [{ rateId: "standard", amount: 23 }] },
    taxAmount: 315,
  };
  await order("tax-report-paid", {
    placedAt: "2026-03-09T03:30:00.000Z",
    pricingSnapshot: {
      adjustments: { taxBreakdown, fees: [{ taxes: [{ rateId: "standard", amount: 12 }] }] },
    },
  });
  await order("tax-report-refunded", {
    status: "refunded",
    paymentStatus: "refunded",
    placedAt: "2026-03-08T15:00:00.000Z",
    pricingSnapshot: {
      adjustments: {
        taxBreakdown: {
          lines: [{ taxes: [{ rateId: "standard", amount: 100 }] }],
          shipping: { taxes: [] },
          taxAmount: 100,
        },
      },
    },
  });
  await order("tax-report-failed", {
    status: "cancelled",
    paymentStatus: "failed",
    pricingSnapshot: { adjustments: { taxBreakdown } },
  });
  await order("tax-report-hidden", {
    placedAt: "2026-03-09T03:30:00.000Z",
    pricingSnapshot: { adjustments: { taxBreakdown } },
  });

  const authorize = vi.fn(
    async ({ orderId }: { orderId: string }) => orderId !== "tax-report-hidden",
  );
  const listAuthorizedOrders = vi.fn(async () => ({
    orderIds: ["tax-report-paid", "tax-report-refunded", "tax-report-failed", "tax-report-hidden"],
    nextCursor: null,
  }));
  const operation = orderAdministrationOps({ authorize, listAuthorizedOrders })[8];
  expect(operation?.name).toBe("tancommerceGetOrderTaxReport");
  const result = await operation?.run(
    { startDate: "2026-03-08", endDate: "2026-03-08" },
    staffContext(),
  );
  expect(listAuthorizedOrders).toHaveBeenCalledWith(
    expect.objectContaining({
      purpose: "analytics-report",
      limit: 50,
    }),
  );
  expect(listAuthorizedOrders).not.toHaveBeenCalledWith(
    expect.objectContaining({ placedAtFrom: expect.anything() }),
  );
  expect(result).toEqual({
    startDate: "2026-03-08",
    endDate: "2026-03-08",
    timeZone: "America/New_York",
    dateBasis: "order_placement_and_refund_recorded_at",
    refundsIncluded: true,
    ordersIncluded: 2,
    ordersMissingTaxBreakdown: 0,
    refundsIncludedCount: 0,
    refundsMissingRecordedAt: 0,
    refundsMissingTaxAllocation: 0,
    unconfirmedRefunds: 0,
    marketplaceOrdersWithRefunds: 0,
    complete: true,
    totalsByCurrency: [{ currency: "USD", taxAmount: 415 }],
    byDateAndRate: [
      { date: "2026-03-08", currency: "USD", rateId: null, taxAmount: 5 },
      { date: "2026-03-08", currency: "USD", rateId: "reduced", taxAmount: 45 },
      { date: "2026-03-08", currency: "USD", rateId: "standard", taxAmount: 365 },
      { date: "2026-03-08", currency: "USD", rateId: "unattributed", taxAmount: 0 },
    ],
  });
  expect(JSON.stringify(result)).not.toContain("tax-report-paid");
  expect(authorize).toHaveBeenCalledTimes(4);
  vi.useRealTimers();
});

it("fails closed when the host cannot resolve analytics order inclusion", async () => {
  const listAuthorizedOrders = vi.fn(async () => {
    throw new Error("import eligibility is unavailable");
  });
  const operation = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders,
  }).find(({ name }) => name === "tancommerceGetOrderTaxReport");
  if (!operation || operation.name !== "tancommerceGetOrderTaxReport") {
    throw new Error("The tax report operation was not registered.");
  }

  await expect(
    operation.run({ startDate: "2026-03-08", endDate: "2026-03-08" }, staffContext()),
  ).rejects.toMatchObject({ code: "INTERNAL" });
  expect(listAuthorizedOrders).toHaveBeenCalledWith(
    expect.objectContaining({ purpose: "analytics-report" }),
  );
});

it("uses the host analytics inclusion result without counting excluded orders", async () => {
  const taxBreakdown = {
    lines: [],
    shipping: { taxes: [] },
    taxAmount: 125,
  };
  await order("analytics-included-order", {
    pricingSnapshot: { adjustments: { taxBreakdown } },
  });
  await order("analytics-excluded-import", {
    pricingSnapshot: {
      adjustments: {
        taxBreakdown: { ...taxBreakdown, taxAmount: 890 },
      },
    },
  });
  const listAuthorizedOrders = vi.fn(async (input: { purpose?: "analytics-report" }) => ({
    orderIds:
      input.purpose === "analytics-report"
        ? ["analytics-included-order"]
        : ["analytics-included-order", "analytics-excluded-import"],
    nextCursor: null,
  }));
  const operation = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders,
  }).find(({ name }) => name === "tancommerceGetOrderTaxReport");
  if (!operation || operation.name !== "tancommerceGetOrderTaxReport") {
    throw new Error("The tax report operation was not registered.");
  }

  const today = new Date().toISOString().slice(0, 10);
  const result = await operation.run({ startDate: today, endDate: today }, staffContext());
  expect(result).toMatchObject({
    ordersIncluded: 1,
    totalsByCurrency: [{ currency: "USD", taxAmount: 125 }],
  });
  expect(listAuthorizedOrders).toHaveBeenCalledWith(
    expect.objectContaining({ purpose: "analytics-report" }),
  );
});

it("finds an older host-authorized order to report its refund tax on the recorded date", async () => {
  await commitDocument(
    "store_settings",
    "time-zone",
    { key: "time_zone", valueJson: "UTC", published: false },
    { ctx: context },
  );
  const refundDate = Date.parse("2026-04-10T12:00:00.000Z");
  await order("tax-report-old-refund", {
    placedAt: "2020-01-01T12:00:00.000Z",
    status: "refunded",
    paymentStatus: "refunded",
    refundedAmount: 4600,
    pricingSnapshot: {
      adjustments: {
        taxBreakdown: {
          lines: [{ taxes: [{ rateId: "standard", amount: 100 }] }],
          shipping: { taxes: [] },
          taxAmount: 100,
        },
      },
    },
    refundLedger: {
      orderId: "tax-report-old-refund",
      entries: [
        {
          requestId: "11111111-1111-4111-8111-111111111111",
          digest: "a".repeat(64),
          actor: "staff-1",
          amount: 4600,
          currency: "USD",
          method: "manual",
          components: {
            items: [
              {
                variantId: "mug-blue",
                quantity: 2,
                amount: 4600,
                taxAmount: 100,
                taxes: [{ rateId: "standard", amount: 100 }],
              },
            ],
            fees: [],
          },
          externalReference: "manual-refund-1",
          status: "recorded",
          createdAt: refundDate,
          refundedAt: refundDate,
        },
      ],
    },
  });
  const listAuthorizedOrders = vi.fn(async () => ({
    orderIds: ["tax-report-old-refund"],
    nextCursor: null,
  }));
  const operation = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders,
  }).find(({ name }) => name === "tancommerceGetOrderTaxReport");
  if (!operation || operation.name !== "tancommerceGetOrderTaxReport") {
    throw new Error("The order tax report operation was not registered.");
  }

  const result = await operation.run(
    { startDate: "2026-04-10", endDate: "2026-04-10" },
    staffContext(),
  );

  expect(listAuthorizedOrders).toHaveBeenCalledWith(expect.objectContaining({ limit: 50 }));
  expect(listAuthorizedOrders).not.toHaveBeenCalledWith(
    expect.objectContaining({ placedAtFrom: expect.anything() }),
  );
  expect(listAuthorizedOrders).not.toHaveBeenCalledWith(
    expect.objectContaining({ placedAtBefore: expect.anything() }),
  );
  expect(result).toMatchObject({
    ordersIncluded: 0,
    refundsIncludedCount: 1,
    complete: true,
    totalsByCurrency: [{ currency: "USD", taxAmount: -100 }],
    byDateAndRate: [{ date: "2026-04-10", currency: "USD", rateId: "standard", taxAmount: -100 }],
  });
});

it("marks missing tax snapshots incomplete and rejects malformed or overflowing tax data", async () => {
  await order("tax-report-missing", { pricingSnapshot: undefined });
  const report = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders: async () => ({ orderIds: ["tax-report-missing"], nextCursor: null }),
  })[8];
  const today = new Date().toISOString().slice(0, 10);
  await expect(
    report?.run({ startDate: today, endDate: today }, staffContext()),
  ).resolves.toMatchObject({
    ordersIncluded: 0,
    ordersMissingTaxBreakdown: 1,
    complete: false,
    totalsByCurrency: [],
  });

  await order("tax-report-malformed", {
    pricingSnapshot: {
      adjustments: {
        taxBreakdown: {
          lines: [{ taxes: [{ rateId: "standard", amount: -1 }] }],
          shipping: { taxes: [] },
          taxAmount: 0,
        },
      },
    },
  });
  const malformed = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders: async () => ({ orderIds: ["tax-report-malformed"], nextCursor: null }),
  })[8];
  await expect(
    malformed?.run({ startDate: today, endDate: today }, staffContext()),
  ).rejects.toThrow("tax data is malformed");

  await order("tax-report-inconsistent", {
    pricingSnapshot: {
      adjustments: {
        tax: 1,
        taxBreakdown: { lines: [], shipping: { taxes: [] }, taxAmount: 0 },
      },
    },
  });
  const inconsistent = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders: async () => ({ orderIds: ["tax-report-inconsistent"], nextCursor: null }),
  })[8];
  await expect(
    inconsistent?.run({ startDate: today, endDate: today }, staffContext()),
  ).rejects.toThrow("do not match the recorded tax total");

  await order("tax-report-overflow-a", {
    pricingSnapshot: {
      adjustments: {
        taxBreakdown: { lines: [], shipping: { taxes: [] }, taxAmount: Number.MAX_SAFE_INTEGER },
      },
    },
  });
  await order("tax-report-overflow-b", {
    pricingSnapshot: {
      adjustments: { taxBreakdown: { lines: [], shipping: { taxes: [] }, taxAmount: 1 } },
    },
  });
  const overflow = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders: async () => ({
      orderIds: ["tax-report-overflow-a", "tax-report-overflow-b"],
      nextCursor: null,
    }),
  })[8];
  await expect(overflow?.run({ startDate: today, endDate: today }, staffContext())).rejects.toThrow(
    "tax report totals exceed supported bounds",
  );
});

it("rejects duplicate discovery and discovers older orders for refund-date reporting", async () => {
  const today = new Date().toISOString().slice(0, 10);
  const duplicate = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders: async () => ({
      orderIds: ["tax-report-duplicate", "tax-report-duplicate"],
      nextCursor: null,
    }),
  })[8];
  await expect(duplicate.run({ startDate: today, endDate: today }, staffContext())).rejects.toThrow(
    "tax report discovery is unavailable",
  );

  await order("tax-report-outside-range", {
    placedAt: "2020-01-01T00:00:00.000Z",
    pricingSnapshot: {
      adjustments: {
        taxBreakdown: { lines: [], shipping: { taxes: [] }, taxAmount: 0 },
      },
    },
  });
  const outsideRange = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders: async () => ({
      orderIds: ["tax-report-outside-range"],
      nextCursor: null,
    }),
  })[8];
  await expect(
    outsideRange.run({ startDate: today, endDate: today }, staffContext()),
  ).resolves.toMatchObject({
    ordersIncluded: 0,
    refundsIncludedCount: 0,
    totalsByCurrency: [],
    complete: true,
  });
});

it("includes reportable order states and keeps currencies separate", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-03-08T12:00:00.000Z"));
  await commitDocument(
    "store_settings",
    "time-zone",
    { key: "time_zone", valueJson: "UTC", published: false },
    { ctx: context },
  );
  const pricingSnapshot = {
    adjustments: {
      taxBreakdown: { lines: [], shipping: { taxes: [] }, taxAmount: 1 },
    },
  };
  for (const status of [
    "processing",
    "paid",
    "fulfilled",
    "partially_refunded",
    "refunded",
  ] as const) {
    await order(`tax-state-${status}`, {
      status,
      currency: status === "paid" ? "EUR" : "USD",
      placedAt: "2026-03-08T12:00:00.000Z",
      pricingSnapshot,
    });
  }
  for (const status of ["pending", "on-hold", "cancelled"] as const) {
    await order(`tax-state-${status}`, {
      status,
      placedAt: "2026-03-08T12:00:00.000Z",
      pricingSnapshot,
    });
  }
  const report = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders: async () => ({
      orderIds: [
        "tax-state-processing",
        "tax-state-paid",
        "tax-state-fulfilled",
        "tax-state-partially_refunded",
        "tax-state-refunded",
        "tax-state-pending",
        "tax-state-on-hold",
        "tax-state-cancelled",
      ],
      nextCursor: null,
    }),
  })[8];
  await expect(
    report.run({ startDate: "2026-03-08", endDate: "2026-03-08" }, staffContext()),
  ).resolves.toMatchObject({
    ordersIncluded: 5,
    totalsByCurrency: [
      { currency: "EUR", taxAmount: 1 },
      { currency: "USD", taxAmount: 4 },
    ],
    byDateAndRate: [
      { date: "2026-03-08", currency: "EUR", rateId: null, taxAmount: 1 },
      { date: "2026-03-08", currency: "USD", rateId: null, taxAmount: 4 },
    ],
  });
  vi.useRealTimers();
});

it("denies tax-report access to non-staff actors", async () => {
  const report = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders: async () => ({ orderIds: [], nextCursor: null }),
  })[8];
  await expect(
    report?.run(
      { startDate: "2026-03-08", endDate: "2026-03-08" },
      { ...staffContext(), actor: "mcp" },
    ),
  ).rejects.toThrow("access");
});

it("records an authorized manual external refund once and updates the order payment summary", async () => {
  await checkoutAttempt("manual-refund", { paymentStatus: "paid" });
  await order("manual-refund", {
    checkoutAttemptId: "manual-refund",
    offlineStoreKey: "bank_transfer",
    offlinePayment: offlinePaymentSnapshot(),
  });
  await offlineReceipt("manual-refund");
  const authorize = vi.fn(async () => true);
  const record = orderRefundOps({ authorize })[0];
  const staff = staffContext();
  staff.session.permissions.push("content.publish");
  const input = {
    orderId: "manual-refund",
    requestId: "11111111-1111-4111-8111-111111111111",
    amount: 1200,
    externalReference: "bank-receipt-17",
    reason: "Customer return",
  };

  const result = await record.run(input, staff);
  expect(result).toEqual({
    status: "recorded",
    duplicate: false,
    amount: 1200,
    currency: "USD",
    refundedAmount: 1200,
    remainingAmount: 3400,
    paymentStatus: "partially_refunded",
  });
  expect(JSON.stringify(result)).not.toContain("bank-receipt-17");
  expect(JSON.stringify(result)).not.toContain("Customer return");
  const firstRefund = await getAs(context, { collection: "order", id: "manual-refund" });
  expect(firstRefund).toMatchObject({
    doc: {
      refundedAmount: 1200,
      paymentStatus: "partially_refunded",
      refundLedger: {
        orderId: "manual-refund",
        entries: [
          {
            requestId: input.requestId,
            amount: 1200,
            externalReference: input.externalReference,
            reason: input.reason,
            status: "recorded",
            refundedAt: expect.any(Number),
          },
        ],
      },
    },
  });
  const firstRefundedAt = refundLedgerTestSchema.parse(firstRefund?.doc.refundLedger).entries[0]
    ?.refundedAt;

  const orderDetail = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders: async () => ({ orderIds: [], nextCursor: null }),
  }).find((operation) => operation.name === "tancommerceGetAdminOrder");
  if (!orderDetail || orderDetail.name !== "tancommerceGetAdminOrder") {
    throw new Error("Order detail operation was not registered.");
  }
  const detail = await orderDetail.run({ orderId: input.orderId }, staff);
  expect(detail.refundHistory).toEqual([
    {
      requestId: input.requestId,
      amount: 1200,
      method: "manual",
      requestedAt: expect.any(Number),
      refundedAt: firstRefundedAt,
      reason: "Customer return",
    },
  ]);
  expect(JSON.stringify(detail.refundHistory)).not.toContain(input.externalReference);

  await expect(record.run(input, staff)).resolves.toMatchObject({
    status: "recorded",
    duplicate: true,
    refundedAmount: 1200,
    remainingAmount: 3400,
  });
  expect(authorize).toHaveBeenCalledTimes(2);
  expect(authorize).toHaveBeenCalledWith(
    expect.objectContaining({ orderId: "manual-refund", action: "record_manual" }),
  );
  expect(await getAs(context, { collection: "order", id: "manual-refund" })).toMatchObject({
    doc: { refundedAmount: 1200, refundLedger: { entries: [{ amount: 1200 }] } },
  });
  const retriedRefund = await getAs(context, { collection: "order", id: "manual-refund" });
  const retriedRefundedAt = refundLedgerTestSchema.parse(retriedRefund?.doc.refundLedger).entries[0]
    ?.refundedAt;
  expect(retriedRefundedAt).toBe(firstRefundedAt);
});

it("records an itemized manual refund with its saved zero-rate tax row", async () => {
  await checkoutAttempt("manual-refund-components", {
    paymentStatus: "paid",
    quote: {
      version: "b".repeat(64),
      currency: "USD",
      subtotal: 4600,
      payableAmount: 4600,
      items: [{ variantId: "mug-blue", quantity: 2, lineSubtotal: 4600 }],
      adjustments: {
        shipping: 0,
        discount: 0,
        tax: 0,
        taxBreakdown: {
          priceBasis: "exclusive",
          lines: [
            {
              variantId: "mug-blue",
              taxClass: "standard",
              amount: 4600,
              netAmount: 4600,
              taxes: [{ rateId: 20, amount: 0 }],
              taxAmount: 0,
              grossAmount: 4600,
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
          taxAmount: 0,
        },
      },
    },
  });
  await order("manual-refund-components", {
    checkoutAttemptId: "manual-refund-components",
    offlineStoreKey: "bank_transfer",
    offlinePayment: offlinePaymentSnapshot(),
  });
  await offlineReceipt("manual-refund-components");
  const record = orderRefundOps({ authorize: async () => true })[0];
  const staff = staffContext();
  staff.session.permissions.push("content.publish");
  const input = {
    orderId: "manual-refund-components",
    requestId: "12111111-1111-4111-8111-111111111111",
    amount: 4600,
    externalReference: "bank-receipt-components",
    components: {
      items: [{ variantId: "mug-blue" }],
      shipping: false,
      fees: [],
    },
  };

  await expect(record.run({ ...input, amount: 4599 }, staff)).rejects.toThrow(
    "Refund amount must equal the selected order components.",
  );
  await expect(record.run(input, staff)).resolves.toMatchObject({
    status: "recorded",
    amount: 4600,
    refundedAmount: 4600,
    paymentStatus: "refunded",
  });
  expect(await getAs(context, { collection: "order", id: input.orderId })).toMatchObject({
    doc: {
      refundLedger: {
        entries: [
          {
            components: {
              items: [
                {
                  variantId: "mug-blue",
                  quantity: 2,
                  amount: 4600,
                  taxAmount: 0,
                  taxes: [{ rateId: 20, amount: 0 }],
                },
              ],
            },
          },
        ],
      },
    },
  });
});

it("restocks only checkout-reduced inventory once for a recorded offline refund", async () => {
  const id = "manual-refund-restock";
  await writeVariant("mug-blue", { inventory: 3, trackInventory: true });
  await checkoutAttempt(id, {
    paymentStatus: "paid",
    completedEffects: ["payment", "order", "reservation", "inventory:mug-blue"],
  });
  await order(id, {
    checkoutAttemptId: id,
    offlineStoreKey: "bank_transfer",
    offlinePayment: offlinePaymentSnapshot(),
  });
  await offlineReceipt(id);
  const record = orderRefundOps({ authorize: async () => true })[0];
  const staff = staffContext();
  staff.session.permissions.push("content.publish");
  const input = {
    orderId: id,
    requestId: "12111111-1111-4111-8111-111111111111",
    amount: 2300,
    externalReference: "bank-refund-restock",
    components: {
      items: [{ variantId: "mug-blue", quantity: 1 }],
      shipping: false,
      fees: [],
    },
    restock: true,
  };

  await expect(
    record.run(
      {
        ...input,
        requestId: "14111111-1111-4111-8111-111111111111",
        components: undefined,
      },
      staff,
    ),
  ).rejects.toThrow("Restock requires at least one selected order item.");
  const results = await Promise.all([record.run(input, staff), record.run(input, staff)]);
  expect(results).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ status: "recorded", restockStatus: "completed", restocked: true }),
    ]),
  );
  expect(await getAs(context, { collection: "product_variant", id: "mug-blue" })).toMatchObject({
    doc: { inventory: 4 },
  });
  await expect(record.run(input, staff)).resolves.toMatchObject({
    status: "recorded",
    duplicate: true,
    restockStatus: "completed",
    restocked: true,
  });
  expect(await getAs(context, { collection: "product_variant", id: "mug-blue" })).toMatchObject({
    doc: { inventory: 4 },
  });
});

it("keeps an offline refund recorded when restock fails and retries restock idempotently", async () => {
  const id = "manual-refund-restock-retry";
  await checkoutAttempt(id, {
    paymentStatus: "paid",
    completedEffects: ["payment", "order", "reservation", "inventory:mug-blue"],
  });
  await order(id, {
    checkoutAttemptId: id,
    offlineStoreKey: "bank_transfer",
    offlinePayment: offlinePaymentSnapshot(),
  });
  await offlineReceipt(id);
  const record = orderRefundOps({ authorize: async () => true })[0];
  const staff = staffContext();
  staff.session.permissions.push("content.publish");
  const input = {
    orderId: id,
    requestId: "13111111-1111-4111-8111-111111111111",
    amount: 4600,
    externalReference: "bank-refund-restock-retry",
    components: { items: [{ variantId: "mug-blue" }], shipping: false, fees: [] },
    restock: true,
  };

  await expect(record.run(input, staff)).resolves.toMatchObject({
    status: "recorded",
    restockStatus: "failed",
  });
  expect(await getAs(context, { collection: "order", id })).toMatchObject({
    doc: {
      paymentStatus: "refunded",
      refundLedger: { entries: [{ restockStatus: "failed" }] },
    },
  });
  await writeVariant("mug-blue", { inventory: 3, trackInventory: true });
  await expect(record.run(input, staff)).resolves.toMatchObject({
    status: "recorded",
    duplicate: true,
    restockStatus: "completed",
    restocked: true,
  });
  expect(await getAs(context, { collection: "product_variant", id: "mug-blue" })).toMatchObject({
    doc: { inventory: 5 },
  });
});

it("records a full offline refund without changing an already fulfilled order", async () => {
  await checkoutAttempt("refund-full", { paymentStatus: "paid" });
  await order("refund-full", {
    checkoutAttemptId: "refund-full",
    offlineStoreKey: "bank_transfer",
    offlinePayment: offlinePaymentSnapshot(),
    status: "fulfilled",
  });
  await offlineReceipt("refund-full");
  const record = orderRefundOps({ authorize: async () => true })[0];
  const staff = staffContext();
  staff.session.permissions.push("content.publish");

  await expect(
    record.run(
      {
        orderId: "refund-full",
        requestId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        amount: 4600,
        externalReference: "bank-receipt-full-1",
      },
      staff,
    ),
  ).resolves.toMatchObject({
    status: "recorded",
    duplicate: false,
    refundedAmount: 4600,
    remainingAmount: 0,
    paymentStatus: "refunded",
  });
  expect(await getAs(context, { collection: "order", id: "refund-full" })).toMatchObject({
    doc: {
      status: "fulfilled",
      paymentStatus: "refunded",
      refundedAmount: 4600,
    },
  });
});

it("requires cheque clearance and COD collection receipts for their offline refunds", async () => {
  const cases = [
    {
      id: "refund-cheque",
      method: "cheque" as const,
      requestId: "bbbbbbbb-0000-4000-8000-000000000001",
      externalReference: "cheque-refund-1",
    },
    {
      id: "refund-cod",
      method: "cod" as const,
      requestId: "bbbbbbbb-0000-4000-8000-000000000002",
      externalReference: "cod-refund-1",
    },
  ];
  for (const { id, method } of cases) {
    await checkoutAttempt(id, { paymentStatus: "paid" });
    await order(id, {
      checkoutAttemptId: id,
      offlineStoreKey: "offline-store-1",
      offlinePayment: offlinePaymentSnapshot(method),
    });
    await offlineReceipt(id, { method });
  }

  await checkoutAttempt("refund-cod-wrong-outcome", { paymentStatus: "paid" });
  await order("refund-cod-wrong-outcome", {
    checkoutAttemptId: "refund-cod-wrong-outcome",
    offlineStoreKey: "offline-store-1",
    offlinePayment: offlinePaymentSnapshot("cod"),
  });
  await offlineReceipt("refund-cod-wrong-outcome", { method: "cod", outcome: "cleared" });

  const record = orderRefundOps({ authorize: async () => true })[0];
  const staff = staffContext();
  staff.session.permissions.push("content.publish");
  for (const { id, requestId, externalReference } of cases) {
    await expect(
      record.run({ orderId: id, requestId, amount: 500, externalReference }, staff),
    ).resolves.toMatchObject({
      status: "recorded",
      currency: "USD",
      refundedAmount: 500,
      paymentStatus: "partially_refunded",
    });
  }
  await expect(
    record.run(
      {
        orderId: "refund-cod-wrong-outcome",
        requestId: "bbbbbbbb-0000-4000-8000-000000000003",
        amount: 500,
        externalReference: "cod-refund-wrong-outcome",
      },
      staff,
    ),
  ).rejects.toThrow("paid order");
});

it("rejects unauthorized, invalid, excessive, reused, marketplace, and unpaid manual refunds", async () => {
  await checkoutAttempt("refund-guards", { paymentStatus: "paid" });
  await order("refund-guards", {
    checkoutAttemptId: "refund-guards",
    offlineStoreKey: "bank_transfer",
    offlinePayment: offlinePaymentSnapshot(),
  });
  await offlineReceipt("refund-guards");
  await checkoutAttempt("checkout-refund-marketplace", { marketplaceEnabled: true });
  await order("refund-marketplace", {
    checkoutAttemptId: "checkout-refund-marketplace",
  });
  await checkoutAttempt("refund-unpaid", { paymentStatus: "failed" });
  await order("refund-unpaid", {
    checkoutAttemptId: "refund-unpaid",
    offlineStoreKey: "bank_transfer",
    offlinePayment: offlinePaymentSnapshot(),
    paymentStatus: "failed",
    status: "cancelled",
  });
  await checkoutAttempt("refund-mismatched-receipt", { paymentStatus: "paid" });
  await order("refund-mismatched-receipt", {
    checkoutAttemptId: "refund-mismatched-receipt",
    offlineStoreKey: "bank_transfer",
    offlinePayment: offlinePaymentSnapshot(),
  });
  await offlineReceipt("refund-mismatched-receipt", { amount: 4599 });
  await checkoutAttempt("refund-corrupt-ledger", { paymentStatus: "paid" });
  await order("refund-corrupt-ledger", {
    checkoutAttemptId: "refund-corrupt-ledger",
    offlineStoreKey: "bank_transfer",
    offlinePayment: offlinePaymentSnapshot(),
    refundLedger: { orderId: "refund-corrupt-ledger", entries: "invalid" },
  });
  await offlineReceipt("refund-corrupt-ledger");
  await checkoutAttempt("checkout-refund-stripe");
  await order("refund-stripe", { checkoutAttemptId: "checkout-refund-stripe" });
  const authorize = vi.fn(async () => true);
  const record = orderRefundOps({ authorize })[0];
  const staff = staffContext();
  staff.session.permissions.push("content.publish");
  const input = {
    orderId: "refund-guards",
    requestId: "22222222-2222-4222-8222-222222222222",
    amount: 5000,
    externalReference: "external-refund-1",
  };

  await expect(record.run(input, staff)).rejects.toThrow("remaining order amount");
  await expect(record.run({ ...input, amount: 0 }, staff)).rejects.toThrow();
  await expect(record.run({ ...input, externalReference: "   " }, staff)).rejects.toThrow();
  await expect(record.run({ ...input, amount: 1000 }, staff)).resolves.toMatchObject({
    status: "recorded",
    refundedAmount: 1000,
  });
  await expect(
    record.run({ ...input, amount: 900, externalReference: "changed" }, staff),
  ).rejects.toThrow("request ID was reused");
  await expect(
    record.run(
      {
        ...input,
        orderId: "refund-guards",
        requestId: "33333333-3333-4333-8333-333333333333",
        amount: 100,
        externalReference: "external-refund-1",
      },
      staff,
    ),
  ).rejects.toThrow("already recorded");
  await expect(
    record.run(
      {
        ...input,
        orderId: "refund-stripe",
        requestId: "99999999-9999-4999-8999-999999999999",
        amount: 100,
        externalReference: "stripe-manual-refund",
      },
      staff,
    ),
  ).rejects.toThrow("limited to confirmed offline-payment orders");
  await expect(
    record.run(
      {
        ...input,
        orderId: "refund-marketplace",
        requestId: "44444444-4444-4444-8444-444444444444",
        amount: 100,
        externalReference: "marketplace-refund-1",
      },
      staff,
    ),
  ).rejects.toThrow("marketplace refund workflow");
  await expect(
    record.run(
      {
        ...input,
        orderId: "refund-unpaid",
        requestId: "55555555-5555-4555-8555-555555555555",
        amount: 100,
        externalReference: "unpaid-refund-1",
      },
      staff,
    ),
  ).rejects.toThrow("paid order");
  await expect(
    record.run(
      {
        ...input,
        orderId: "refund-mismatched-receipt",
        requestId: "aaaaaaaa-0000-4000-8000-000000000001",
        amount: 100,
        externalReference: "mismatched-receipt-refund",
      },
      staff,
    ),
  ).rejects.toThrow("paid order");
  await expect(
    record.run(
      {
        ...input,
        orderId: "refund-corrupt-ledger",
        requestId: "aaaaaaaa-0000-4000-8000-000000000002",
        amount: 100,
        externalReference: "corrupt-ledger-refund",
      },
      staff,
    ),
  ).rejects.toThrow("Refund ledger is inconsistent");

  const denied = staffContext();
  denied.session.permissions = ["content.read"];
  await expect(record.run(input, denied)).rejects.toThrow("staff refund access");
  await expect(record.run(input, { ...staff, actor: "mcp" })).rejects.toThrow(
    "staff refund access",
  );
  authorize.mockResolvedValueOnce(false);
  await expect(
    record.run(
      {
        ...input,
        requestId: "66666666-6666-4666-8666-666666666666",
        amount: 100,
        externalReference: "denied-refund",
      },
      staff,
    ),
  ).rejects.toThrow("not found");
});

it("serializes concurrent manual refunds against the remaining order balance", async () => {
  await checkoutAttempt("refund-race", { paymentStatus: "paid" });
  await order("refund-race", {
    checkoutAttemptId: "refund-race",
    offlineStoreKey: "bank_transfer",
    offlinePayment: offlinePaymentSnapshot(),
  });
  await offlineReceipt("refund-race");
  const record = orderRefundOps({ authorize: async () => true })[0];
  const staff = staffContext();
  staff.session.permissions.push("content.publish");
  const attempts = await Promise.allSettled([
    record.run(
      {
        orderId: "refund-race",
        requestId: "77777777-7777-4777-8777-777777777777",
        amount: 3000,
        externalReference: "race-refund-a",
      },
      staff,
    ),
    record.run(
      {
        orderId: "refund-race",
        requestId: "88888888-8888-4888-8888-888888888888",
        amount: 3000,
        externalReference: "race-refund-b",
      },
      staff,
    ),
  ]);

  expect(attempts.filter((attempt) => attempt.status === "fulfilled")).toHaveLength(1);
  const saved = await getAs(context, { collection: "order", id: "refund-race" });
  expect(saved?.doc.refundedAmount).toBe(3000);
  expect(saved?.doc.paymentStatus).toBe("partially_refunded");
});

it("reads an order detail only after rechecking host authorization in its storage transaction", async () => {
  await order("order-owned", {
    pricingSnapshot: {
      adjustments: {
        pickup: {
          location: "Main store",
          hours: "9 am to 5 pm",
          instructions: "Use the side door",
        },
        unrelated: "private adjustment",
      },
    },
    items: [
      {
        variantId: "mug-blue",
        productId: "mug-product",
        quantity: 2,
        backorderedQuantity: 1,
        unitAmount: 2300,
      },
    ],
  });
  const authorize = vi.fn(async ({ orderId }: { orderId: string }) => orderId === "order-owned");
  const [, get] = orderAdministrationOps({
    authorize,
    listAuthorizedOrders: async () => ({ orderIds: [], nextCursor: null }),
  });

  const result = await get.run({ orderId: "order-owned" }, staffContext());

  expect(result).toEqual({
    orderId: "order-owned",
    revision: 1,
    orderNumber: "TC-order-owned",
    customerEmail: "order-owned@example.test",
    status: "processing",
    paymentStatus: "paid",
    fulfillmentStatus: "ready",
    amount: 4600,
    refundedAmount: 0,
    currency: "USD",
    itemCount: 1,
    pickup: { location: "Main store", hours: "9 am to 5 pm", instructions: "Use the side door" },
    refundMethod: "unsupported",
    costTotal: null,
    refundedCostTotal: null,
    items: [
      {
        variantId: "mug-blue",
        productId: "mug-product",
        quantity: 2,
        backorderedQuantity: 1,
        unitAmount: 2300,
        refundedQuantity: 0,
        costAmount: null,
        refundedCostAmount: null,
      },
    ],
  });
  expect(JSON.stringify(result)).not.toContain("pi_private");
  expect(JSON.stringify(result)).not.toContain("provider_private");
  expect(JSON.stringify(result)).not.toContain("acct_private");
  expect(authorize).toHaveBeenCalledOnce();
});

it("shows shipping destination only on authorized order detail with a matching checkout", async () => {
  const orderId = "checkout-" + "a".repeat(64);
  const mismatchedOrderId = "checkout-" + "b".repeat(64);
  const shippingDestination = { country: "US", region: "NY", city: "Albany", postcode: "12207" };
  const shippingStreet = { line1: "12 Test Street", line2: "Unit 2" };
  await checkoutAttempt(orderId, { shippingDestination, shippingStreet, paymentStatus: "paid" });
  await order(orderId, { checkoutAttemptId: orderId });
  const otherAttemptId = "checkout-" + "c".repeat(64);
  await checkoutAttempt(otherAttemptId, { shippingDestination, paymentStatus: "paid" });
  await order(mismatchedOrderId, { checkoutAttemptId: otherAttemptId });
  const [list, get] = orderAdministrationOps({
    authorize: async ({ orderId: id }) => id === orderId || id === mismatchedOrderId,
    listAuthorizedOrders: async () => ({ orderIds: [orderId], nextCursor: null }),
  });
  expect(await get.run({ orderId }, staffContext())).toMatchObject({
    shippingDestination,
    shippingStreet,
  });
  expect(await get.run({ orderId: mismatchedOrderId }, staffContext())).not.toHaveProperty(
    "shippingDestination",
  );
  const listed = await list.run({}, staffContext());
  expect(listed).toMatchObject({ items: [{ orderId }] });
  expect(listed).not.toHaveProperty("items.0.shippingDestination");
  expect(listed).not.toHaveProperty("items.0.shippingStreet");
});

it("shows staff the saved order cost after a confirmed item refund", async () => {
  await order("order-cogs", {
    items: [{ variantId: "mug-blue", quantity: 2, unitAmount: 2300, unitCostAmount: 500 }],
    refundedAmount: 900,
    refundLedger: {
      orderId: "order-cogs",
      entries: [
        {
          requestId: "00000000-0000-4000-8000-000000000021",
          digest: "a".repeat(64),
          actor: "staff-1",
          amount: 900,
          currency: "USD",
          method: "manual",
          components: {
            items: [
              {
                variantId: "mug-blue",
                quantity: 1,
                amount: 900,
                taxAmount: 0,
                taxes: [],
              },
            ],
            fees: [],
          },
          externalReference: "refund-cogs-21",
          status: "recorded",
          createdAt: 1,
        },
      ],
    },
  });
  const [, getOrder] = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders: async () => ({ orderIds: [], nextCursor: null }),
  });

  const result = await getOrder.run({ orderId: "order-cogs" }, staffContext());

  expect(result).toMatchObject({
    costTotal: 500,
    refundedCostTotal: 500,
    items: [
      {
        unitCostAmount: 500,
        refundedQuantity: 1,
        costAmount: 500,
        refundedCostAmount: 500,
      },
    ],
  });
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

it("denies download reports to agents and scoped API sessions before reading events", async () => {
  const operations = orderAdministrationOps(
    {
      authorize: async () => true,
      listAuthorizedOrders: async () => ({ orderIds: [], nextCursor: null }),
    },
    "store-download-report",
  );
  type DownloadReportOperation = Extract<
    (typeof operations)[number],
    { name: "tancommerceGetDownloadReport" }
  >;
  const report = operations.find(
    (operation): operation is DownloadReportOperation =>
      operation.name === "tancommerceGetDownloadReport",
  );
  if (!report) {
    throw new Error("The store-scoped download report operation was not registered.");
  }
  const exportCsv = operations.find(
    (operation) => operation.name === "tancommerceExportDownloadReportCsv",
  );
  if (!exportCsv) {
    throw new Error("The store-scoped download CSV operation was not registered.");
  }
  const ctx = staffContext();
  const deniedContexts = [
    { ...ctx, actor: "mcp" as const },
    { ...ctx, request: undefined },
    { ...ctx, session: { ...ctx.session, agent: "review-agent" } },
    { ...ctx, session: { ...ctx.session, scope: { apiKeyId: "download-report-key" } } },
    { ...ctx, session: { ...ctx.session, scope: { collections: ["product"] } } },
  ];

  for (const denied of deniedContexts) {
    await expect(
      report.run({ startDate: "2026-03-08", endDate: "2026-03-08" }, denied),
    ).rejects.toThrow("access");
    await expect(
      exportCsv.run({ startDate: "2026-03-08", endDate: "2026-03-08" }, denied),
    ).rejects.toThrow("access");
    await expect(
      report.run(
        {
          startDate: "2026-03-08",
          endDate: "2026-03-08",
          customerEmailSearch: "private@example.test",
        },
        denied,
      ),
    ).rejects.toThrow("access");
    await expect(
      exportCsv.run(
        {
          startDate: "2026-03-08",
          endDate: "2026-03-08",
          customerEmailSearch: "private@example.test",
        },
        denied,
      ),
    ).rejects.toThrow("access");
  }

  const orderOnlyCollectionScope = {
    ...ctx,
    session: { ...ctx.session, scope: { collections: ["order"] } },
  };
  await expect(
    report.run(
      {
        startDate: "2026-03-08",
        endDate: "2026-03-08",
        productSearch: "Manual",
      },
      orderOnlyCollectionScope,
    ),
  ).rejects.toThrow();
  await expect(
    exportCsv.run(
      {
        startDate: "2026-03-08",
        endDate: "2026-03-08",
        productSearch: "Manual",
      },
      orderOnlyCollectionScope,
    ),
  ).rejects.toThrow();
  await expect(
    report.run(
      {
        startDate: "2026-03-08",
        endDate: "2026-03-08",
        sortBy: "productTitle",
      },
      orderOnlyCollectionScope,
    ),
  ).rejects.toThrow();
  await expect(
    exportCsv.run(
      {
        startDate: "2026-03-08",
        endDate: "2026-03-08",
        sortBy: "productTitle",
      },
      orderOnlyCollectionScope,
    ),
  ).rejects.toThrow();
});

it("does not pre-filter order IDs before applying any matching to download reports", async () => {
  const today = new Date().toISOString().slice(0, 10);
  const storeId = "download-report-any-store";
  const productTitles = [
    ["download-report-any-manual", "Owner Manual"],
    ["download-report-any-other", "Product Guide"],
  ] as const;
  for (const [id, title] of productTitles) {
    await commitDocument(
      "product",
      id,
      { title, categories: [], published: true },
      { ctx: context },
    );
  }
  const records = [
    ["order-match", "order-any-selected", "download-report-any-other"],
    ["product-match", "order-any-other", "download-report-any-manual"],
    ["both-match", "order-any-selected", "download-report-any-manual"],
    ["neither-match", "order-any-other", "download-report-any-other"],
  ] as const;
  for (const [id, orderId, productId] of records) {
    await commitDocument(
      downloadDeliveryEventCollection.name,
      `download-report-any-${id}`,
      {
        storeId,
        grantId: `grant-${id}`,
        orderId,
        productId,
        variantId: `variant-${id}`,
        fileName: `${id}.pdf`,
        downloadNumber: 1,
        authorizedAt: `${today}T12:00:00.000Z`,
        published: false,
      },
      { ctx: context },
    );
  }
  const report = orderAdministrationOps(
    {
      authorize: async () => true,
      listAuthorizedOrders: async () => ({ orderIds: [], nextCursor: null }),
    },
    storeId,
  ).find(({ name }) => name === "tancommerceGetDownloadReport");
  if (!report || report.name !== "tancommerceGetDownloadReport") {
    throw new Error("The store-scoped downloads report operation was not registered.");
  }

  await expect(
    report.run(
      {
        startDate: today,
        endDate: today,
        orderId: "order-any-selected",
        productSearch: "manual",
        filterMatch: "any",
      },
      staffContext(),
    ),
  ).resolves.toMatchObject({
    filterMatch: "any",
    downloadAuthorizations: 3,
    byHour: [{ hour: 12, downloadAuthorizations: 3 }],
    items: [
      { eventId: "download-report-any-both-match" },
      { eventId: "download-report-any-order-match" },
      { eventId: "download-report-any-product-match" },
    ],
  });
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
        refundedAmount: 0,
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
  const storedOrder = await (await getStorage()).getDocument("order", "order-complete");
  expect(z.iso.datetime().parse(storedOrder?.doc.completedAt)).toBeTruthy();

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

it("reports host-authorized product sales with store date filtering and catalog labels", async () => {
  const placedAt = new Date().toISOString();
  const today = placedAt.slice(0, 10);
  await writeVariant("mug-blue");
  await order("product-sales-order", {
    placedAt,
    amount: 4500,
    items: [{ variantId: "mug-blue", quantity: 2, unitAmount: 2500 }],
    pricingSnapshot: {
      currency: "USD",
      adjustments: { discount: 500 },
      coupon: {
        discount: 500,
        lineDiscounts: [{ variantId: "mug-blue", amount: 500 }],
      },
    },
    refundLedger: { orderId: "product-sales-order", entries: [] },
  });
  await order("product-sales-hidden", {
    placedAt,
    amount: 4600,
    items: [{ variantId: "mug-blue", quantity: 2, unitAmount: 2300 }],
    pricingSnapshot: { currency: "USD", adjustments: { discount: 0 } },
  });

  const authorize = vi.fn(
    async ({ orderId }: { orderId: string }) => orderId !== "product-sales-hidden",
  );
  const listAuthorizedOrders = vi.fn(async () => ({
    orderIds: ["product-sales-order", "product-sales-hidden"],
    nextCursor: null,
  }));
  const operation = orderAdministrationOps({ authorize, listAuthorizedOrders })[9];
  expect(operation?.name).toBe("tancommerceGetProductSalesReport");
  const result = await operation?.run({ startDate: today, endDate: today }, staffContext());

  expect(listAuthorizedOrders).toHaveBeenCalledWith(
    expect.objectContaining({
      placedAtBefore: expect.any(String),
      limit: 50,
    }),
  );
  expect(listAuthorizedOrders).not.toHaveBeenCalledWith(
    expect.objectContaining({ placedAtFrom: expect.anything() }),
  );
  expect(result).toMatchObject({
    startDate: today,
    endDate: today,
    timeZone: "UTC",
    weekStartsOn: 1,
    dateBasis: "order_placement",
    refundAttribution: "refund_event_date",
    complete: true,
    totalsByCurrency: [{ currency: "USD", itemsSold: 2, netSales: 4500, orders: 1 }],
    dailyTotalsByCurrency: [
      { date: today, currency: "USD", itemsSold: 2, netSales: 4500, orders: 1 },
    ],
    items: [
      {
        variantId: "mug-blue",
        productTitle: "Mug",
        sku: "MUG-BLUE",
        currency: "USD",
        itemsSold: 2,
        netSales: 4500,
        orders: 1,
      },
    ],
  });
  const hourlyTotalsBySlot = (
    result as {
      hourlyTotalsBySlot: Array<{
        totalsByCurrency: Array<{ currency: string; itemsSold: number; netSales: number }>;
      }>;
    }
  ).hourlyTotalsBySlot;
  expect(hourlyTotalsBySlot).toHaveLength(24);
  expect(
    hourlyTotalsBySlot
      .flatMap((slot) => slot.totalsByCurrency)
      .filter(({ currency }) => currency === "USD"),
  ).toEqual([{ currency: "USD", itemsSold: 2, netSales: 4500, orders: 1 }]);
  expect(authorize).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(result)).not.toContain("product-sales-order");
  expect(JSON.stringify(result)).not.toContain("example.test");
  expect(JSON.stringify(result)).not.toContain("pi_private");
});

it("segments a variable product report by sold variants without exposing order identities", async () => {
  const today = new Date().toISOString().slice(0, 10);
  await commitDocument(
    "product",
    "variation-chart-product",
    { title: "Variable mug", productType: "variable", published: true },
    { ctx: context },
  );
  await commitDocument(
    "product",
    "variation-chart-other-product",
    { title: "Other product", productType: "simple", published: true },
    { ctx: context },
  );
  await writeVariant("variation-chart-blue", { product: "variation-chart-product" });
  await writeVariant("variation-chart-red", { product: "variation-chart-product" });
  await writeVariant("variation-chart-other", { product: "variation-chart-other-product" });
  await order("variation-chart-order-one", {
    placedAt: `${today}T09:15:00.000Z`,
    amount: 3300,
    items: [
      { variantId: "variation-chart-blue", quantity: 2, unitAmount: 1000 },
      { variantId: "variation-chart-red", quantity: 1, unitAmount: 500 },
      { variantId: "variation-chart-other", quantity: 1, unitAmount: 800 },
    ],
    pricingSnapshot: { currency: "USD" },
  });
  await order("variation-chart-order-two", {
    placedAt: `${today}T11:15:00.000Z`,
    amount: 1000,
    items: [{ variantId: "variation-chart-blue", quantity: 1, unitAmount: 1000 }],
    pricingSnapshot: { currency: "USD" },
  });
  await order("variation-chart-order-three", {
    placedAt: `${today}T13:15:00.000Z`,
    amount: 700,
    currency: "EUR",
    items: [{ variantId: "variation-chart-red", quantity: 1, unitAmount: 700 }],
    pricingSnapshot: { currency: "EUR" },
  });

  const operation = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders: async () => ({
      orderIds: [
        "variation-chart-order-one",
        "variation-chart-order-two",
        "variation-chart-order-three",
      ],
      nextCursor: null,
    }),
  }).find(({ name }) => name === "tancommerceGetProductSalesReport");
  if (!operation || operation.name !== "tancommerceGetProductSalesReport") {
    throw new Error("Product sales report operation was not registered");
  }

  const report = await operation.run(
    {
      startDate: today,
      endDate: today,
      productId: "variation-chart-product",
      groupBy: "variant",
    },
    staffContext(),
  );

  expect(report).toMatchObject({
    variationChartItems: [
      { variantId: "variation-chart-blue", sku: "VARIATION-CHART-BLUE" },
      { variantId: "variation-chart-red", sku: "VARIATION-CHART-RED" },
    ],
    dailyTotalsByVariant: [
      {
        date: today,
        variantId: "variation-chart-blue",
        currency: "USD",
        itemsSold: 3,
        netSales: 3000,
        orders: 2,
      },
      {
        date: today,
        variantId: "variation-chart-red",
        currency: "EUR",
        itemsSold: 1,
        netSales: 700,
        orders: 1,
      },
      {
        date: today,
        variantId: "variation-chart-red",
        currency: "USD",
        itemsSold: 1,
        netSales: 500,
        orders: 1,
      },
    ],
    hourlyTotalsByVariantSlot: expect.arrayContaining([
      {
        hour: "09:00",
        utcOffset: "+00:00",
        totalsByVariantCurrency: [
          {
            variantId: "variation-chart-blue",
            currency: "USD",
            itemsSold: 2,
            netSales: 2000,
            orders: 1,
          },
          {
            variantId: "variation-chart-red",
            currency: "USD",
            itemsSold: 1,
            netSales: 500,
            orders: 1,
          },
        ],
      },
      {
        hour: "11:00",
        utcOffset: "+00:00",
        totalsByVariantCurrency: [
          {
            variantId: "variation-chart-blue",
            currency: "USD",
            itemsSold: 1,
            netSales: 1000,
            orders: 1,
          },
        ],
      },
      {
        hour: "13:00",
        utcOffset: "+00:00",
        totalsByVariantCurrency: [
          {
            variantId: "variation-chart-red",
            currency: "EUR",
            itemsSold: 1,
            netSales: 700,
            orders: 1,
          },
        ],
      },
    ]),
  });
  expect(JSON.stringify(report)).not.toContain("variation-chart-order-");
  expect(JSON.stringify(report)).not.toContain("variation-chart-other");
  const searchFilteredReport = await operation.run(
    {
      startDate: today,
      endDate: today,
      productId: "variation-chart-product",
      search: "VARIATION-CHART-RED",
      groupBy: "variant",
    },
    staffContext(),
  );
  expect(searchFilteredReport).toMatchObject({
    groupBy: "variant",
    variationChartItems: [{ variantId: "variation-chart-red", sku: "VARIATION-CHART-RED" }],
    dailyTotalsByVariant: [
      {
        date: today,
        variantId: "variation-chart-red",
        currency: "EUR",
        itemsSold: 1,
        netSales: 700,
        orders: 1,
      },
      {
        date: today,
        variantId: "variation-chart-red",
        currency: "USD",
        itemsSold: 1,
        netSales: 500,
        orders: 1,
      },
    ],
  });
});

it("returns parent-product rollups with order counts deduplicated across variants", async () => {
  const placedAt = new Date().toISOString();
  const today = placedAt.slice(0, 10);
  await commitDocument(
    "product_category",
    "mug-category",
    { name: "Drinkware", slug: "drinkware", published: false },
    { ctx: context },
  );
  await commitDocument(
    "product",
    "mug",
    {
      title: "Mug",
      productType: "variable",
      sku: "MUG-PARENT",
      categories: ["mug-category"],
      published: true,
    },
    { ctx: context },
  );
  await writeVariant("mug-blue", { product: "mug" });
  await writeVariant("mug-white", { product: "mug" });
  await order("mug-parent-order-one", {
    placedAt,
    amount: 2500,
    items: [
      { variantId: "mug-blue", quantity: 2, unitAmount: 1000 },
      { variantId: "mug-white", quantity: 1, unitAmount: 500 },
    ],
    pricingSnapshot: { currency: "USD" },
  });
  await order("mug-parent-order-two", {
    placedAt,
    amount: 1000,
    items: [{ variantId: "mug-blue", quantity: 1, unitAmount: 1000 }],
    pricingSnapshot: { currency: "USD" },
  });
  const operation = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders: async () => ({
      orderIds: ["mug-parent-order-one", "mug-parent-order-two"],
      nextCursor: null,
    }),
  }).find(({ name }) => name === "tancommerceGetProductSalesReport");
  if (!operation || operation.name !== "tancommerceGetProductSalesReport") {
    throw new Error("Product sales report operation was not registered");
  }

  const result = await operation.run(
    { startDate: today, endDate: today, groupBy: "product" },
    staffContext(),
  );

  expect(result).toMatchObject({
    groupBy: "product",
    totalItems: 1,
    items: [
      {
        productId: "mug",
        productTitle: "Mug",
        sku: "MUG-PARENT",
        categories: [{ categoryId: "mug-category", categoryName: "Drinkware" }],
        currency: "USD",
        variationsSold: 2,
        itemsSold: 4,
        netSales: 3500,
        orders: 2,
      },
    ],
  });
  expect(JSON.stringify(result)).not.toContain("mug-parent-order");
  const skuSorted = await operation.run(
    { startDate: today, endDate: today, groupBy: "product", sortBy: "sku" },
    staffContext(),
  );
  expect(skuSorted).toMatchObject({
    items: [{ productId: "mug", sku: "MUG-PARENT" }],
  });
});

it("sorts product totals by their effective SKU", async () => {
  const placedAt = new Date().toISOString();
  const today = placedAt.slice(0, 10);
  await commitDocument(
    "product",
    "sku-sort-z-product",
    { title: "Zed", productType: "variable", sku: "ZED-001", published: true },
    { ctx: context },
  );
  await commitDocument(
    "product",
    "sku-sort-a-product",
    { title: "Alpha", productType: "variable", sku: "ALPHA-001", published: true },
    { ctx: context },
  );
  await writeVariant("sku-sort-z-variant", { product: "sku-sort-z-product" });
  await writeVariant("sku-sort-a-variant", { product: "sku-sort-a-product" });
  await order("sku-sort-order", {
    placedAt,
    amount: 300,
    items: [
      { variantId: "sku-sort-z-variant", quantity: 1, unitAmount: 200 },
      { variantId: "sku-sort-a-variant", quantity: 1, unitAmount: 100 },
    ],
    pricingSnapshot: { currency: "USD" },
  });
  const operation = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders: async () => ({ orderIds: ["sku-sort-order"], nextCursor: null }),
  }).find(({ name }) => name === "tancommerceGetProductSalesReport");
  if (!operation || operation.name !== "tancommerceGetProductSalesReport") {
    throw new Error("Product sales report operation was not registered");
  }

  const result = await operation.run(
    { startDate: today, endDate: today, groupBy: "product", sortBy: "sku", direction: "asc" },
    staffContext(),
  );

  expect(result).toMatchObject({
    items: [
      { productId: "sku-sort-a-product", sku: "ALPHA-001" },
      { productId: "sku-sort-z-product", sku: "ZED-001" },
    ],
  });
});

it("reports current product stock from every active variant, including unsold variants", async () => {
  const placedAt = new Date().toISOString();
  const today = placedAt.slice(0, 10);
  await commitDocument(
    "product",
    "stock-rollup-product",
    { title: "Stock rollup", productType: "variable", published: true },
    { ctx: context },
  );
  await writeVariant("stock-rollup-sold", {
    product: "stock-rollup-product",
    trackInventory: true,
    inventory: 4,
  });
  await writeVariant("stock-rollup-unsold", {
    product: "stock-rollup-product",
    trackInventory: true,
    inventory: 6,
  });
  await writeVariant("stock-rollup-inactive", {
    product: "stock-rollup-product",
    trackInventory: true,
    inventory: 90,
    isActive: false,
  });
  await commitDocument(
    "product",
    "stock-mixed-product",
    { title: "Mixed stock", productType: "variable", published: true },
    { ctx: context },
  );
  await writeVariant("stock-mixed-sold", {
    product: "stock-mixed-product",
    trackInventory: true,
    inventory: 3,
  });
  await writeVariant("stock-mixed-untracked", {
    product: "stock-mixed-product",
    trackInventory: false,
    stockStatus: "out_of_stock",
    isActive: true,
  });
  await commitDocument(
    "product",
    "stock-untracked-product",
    { title: "Untracked stock", productType: "simple", published: true },
    { ctx: context },
  );
  await writeVariant("stock-untracked-only", {
    product: "stock-untracked-product",
    trackInventory: false,
    stockStatus: "on_backorder",
  });
  await commitDocument(
    "product",
    "stock-no-active-product",
    { title: "No active stock", productType: "simple", published: true },
    { ctx: context },
  );
  await writeVariant("stock-no-active", {
    product: "stock-no-active-product",
    trackInventory: true,
    inventory: 8,
    isActive: false,
  });
  await order("stock-rollup-order", {
    placedAt,
    amount: 1000,
    items: [{ variantId: "stock-rollup-sold", quantity: 1, unitAmount: 1000 }],
    pricingSnapshot: { currency: "USD" },
  });
  await order("stock-mixed-order", {
    placedAt,
    amount: 1000,
    items: [{ variantId: "stock-mixed-sold", quantity: 1, unitAmount: 1000 }],
    pricingSnapshot: { currency: "USD" },
  });
  await order("stock-untracked-order", {
    placedAt,
    amount: 1000,
    items: [{ variantId: "stock-untracked-only", quantity: 1, unitAmount: 1000 }],
    pricingSnapshot: { currency: "USD" },
  });
  await order("stock-no-active-order", {
    placedAt,
    amount: 1000,
    items: [{ variantId: "stock-no-active", quantity: 1, unitAmount: 1000 }],
    pricingSnapshot: { currency: "USD" },
  });

  const operation = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders: async () => ({
      orderIds: [
        "stock-rollup-order",
        "stock-mixed-order",
        "stock-untracked-order",
        "stock-no-active-order",
      ],
      nextCursor: null,
    }),
  }).find(({ name }) => name === "tancommerceGetProductSalesReport");
  if (!operation || operation.name !== "tancommerceGetProductSalesReport") {
    throw new Error("Product sales report operation was not registered");
  }

  const result = await operation.run(
    { startDate: today, endDate: today, groupBy: "product" },
    staffContext(),
  );
  if (!("groupBy" in result) || result.groupBy !== "product") {
    throw new Error("Product sales report returned the wrong row grouping");
  }
  const items = result.items;
  expect(items.find(({ productId }) => productId === "stock-rollup-product")).toMatchObject({
    stockState: "tracked",
    stockQuantity: 10,
    stockStatus: "in_stock",
  });
  expect(items.find(({ productId }) => productId === "stock-mixed-product")).toMatchObject({
    stockState: "mixed",
    stockQuantity: null,
    stockStatus: "in_stock",
  });
  expect(items.find(({ productId }) => productId === "stock-untracked-product")).toMatchObject({
    stockState: "untracked",
    stockQuantity: null,
    stockStatus: "on_backorder",
  });
  expect(items.find(({ productId }) => productId === "stock-no-active-product")).toMatchObject({
    stockState: "unavailable",
    stockQuantity: null,
    stockStatus: null,
  });
});

it("fails closed when current product inventory cannot be read", async () => {
  const placedAt = new Date().toISOString();
  const today = placedAt.slice(0, 10);
  await commitDocument(
    "product",
    "stock-read-failure-product",
    { title: "Stock read failure", productType: "simple", published: true },
    { ctx: context },
  );
  await writeVariant("stock-read-failure-variant", {
    product: "stock-read-failure-product",
    trackInventory: true,
    inventory: 4,
  });
  await order("stock-read-failure-order", {
    placedAt,
    amount: 1000,
    items: [{ variantId: "stock-read-failure-variant", quantity: 1, unitAmount: 1000 }],
    pricingSnapshot: { currency: "USD" },
  });
  const operation = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders: async () => ({
      orderIds: ["stock-read-failure-order"],
      nextCursor: null,
    }),
  }).find(({ name }) => name === "tancommerceGetProductSalesReport");
  if (!operation || operation.name !== "tancommerceGetProductSalesReport") {
    throw new Error("Product sales report operation was not registered");
  }
  const storage = await getStorage();
  const query = vi.spyOn(storage, "queryDocuments").mockRejectedValueOnce(new Error("offline"));
  try {
    await expect(
      operation.run({ startDate: today, endDate: today, groupBy: "product" }, staffContext()),
    ).rejects.toThrow("Product sales report stock lookup is unavailable.");
  } finally {
    query.mockRestore();
  }
});

it("filters product and variant sales by all or any directly assigned categories", async () => {
  const placedAt = new Date().toISOString();
  const today = placedAt.slice(0, 10);
  const wideCategoryIds = Array.from({ length: 21 }, (_, index) => `wide-filter-category-${index}`);
  for (const [id, name] of [
    ["filter-category-a", "Category A"],
    ["filter-category-b", "Category B"],
    ...wideCategoryIds.map((id, index) => [id, `Wide category ${index + 1}`] as const),
  ]) {
    await commitDocument(
      "product_category",
      id,
      { name, slug: id, published: false },
      { ctx: context },
    );
  }
  const products = [
    { id: "category-filter-product-a", categories: ["filter-category-a"] },
    { id: "category-filter-product-b", categories: ["filter-category-b"] },
    {
      id: "category-filter-product-both",
      categories: ["filter-category-a", "filter-category-b", ...wideCategoryIds],
    },
    { id: "category-filter-product-unassigned", categories: [] },
  ] as const;
  for (const { id, categories } of products) {
    await commitDocument(
      "product",
      id,
      { title: `Product ${id}`, categories, published: true },
      { ctx: context },
    );
    await writeVariant(`${id}-variant`, { product: id });
    await order(`${id}-order`, {
      placedAt,
      amount: 1000,
      items: [{ variantId: `${id}-variant`, quantity: 1, unitAmount: 1000 }],
      pricingSnapshot: { currency: "USD" },
    });
  }
  const listAuthorizedOrders = vi.fn(async () => ({
    orderIds: products.map(({ id }) => `${id}-order`),
    nextCursor: null,
  }));
  const operations = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders,
  });
  const operation = operations.find(({ name }) => name === "tancommerceGetProductSalesReport");
  if (!operation || operation.name !== "tancommerceGetProductSalesReport") {
    throw new Error("Product sales report operation was not registered");
  }

  await expect(
    operation.run(
      {
        startDate: today,
        endDate: today,
        categoryIds: ["filter-category-a"],
      },
      {
        ...staffContext(),
        session: {
          ...staffContext().session,
          scope: { collections: ["product", "product_variant"] },
        },
      },
    ),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(listAuthorizedOrders).not.toHaveBeenCalled();

  const allCategories = await operation.run(
    {
      startDate: today,
      endDate: today,
      groupBy: "product",
      categoryIds: ["filter-category-a", "filter-category-b"],
      categoryMatch: "all",
      comparisonProductIds: ["category-filter-product-a", "category-filter-product-both"],
    },
    staffContext(),
  );
  expect(allCategories).toMatchObject({
    totalItems: 1,
    items: [{ productId: "category-filter-product-both", itemsSold: 1, netSales: 1000 }],
    comparisonItems: [{ productId: "category-filter-product-both", itemsSold: 1, netSales: 1000 }],
    dailyTotalsByCurrency: [
      { date: today, currency: "USD", itemsSold: 1, netSales: 1000, orders: 1 },
    ],
  });

  const anyCategory = await operation.run(
    {
      startDate: today,
      endDate: today,
      groupBy: "variant",
      categoryIds: ["filter-category-a", "filter-category-b"],
      categoryMatch: "any",
    },
    staffContext(),
  );
  expect(anyCategory.dailyTotalsByCurrency).toEqual([
    { date: today, currency: "USD", itemsSold: 3, netSales: 3000, orders: 3 },
  ]);
  expect(anyCategory.totalItems).toBe(3);
  expect(
    anyCategory.items
      .flatMap((item) => ("variantId" in item && item.productId ? [item.productId] : []))
      .sort((left, right) => left.localeCompare(right)),
  ).toEqual(
    ["category-filter-product-a", "category-filter-product-b", "category-filter-product-both"].sort(
      (left, right) => left.localeCompare(right),
    ),
  );
  const csvOperation = operations.find(
    ({ name }) => name === "tancommerceExportProductSalesReportCsv",
  );
  if (!csvOperation || csvOperation.name !== "tancommerceExportProductSalesReportCsv") {
    throw new Error("Product sales CSV operation was not registered");
  }
  const filteredCsv = await csvOperation.run(
    {
      startDate: today,
      endDate: today,
      categoryIds: ["filter-category-a", "filter-category-b"],
      categoryMatch: "any",
    },
    staffContext(),
  );
  if (!filteredCsv || typeof filteredCsv !== "object" || !("csv" in filteredCsv)) {
    throw new Error("Expected a ready product sales CSV response");
  }
  expect(filteredCsv.csv).toContain("category-filter-product-a-variant");
  expect(filteredCsv.csv).toContain("category-filter-product-b-variant");
  expect(filteredCsv.csv).toContain("category-filter-product-both-variant");
  expect(filteredCsv.csv).not.toContain("category-filter-product-unassigned-variant");
  expect(filteredCsv.csv).toContain('"[""filter-category-a"",""filter-category-b""]",any');
  await expect(
    operation.run(
      {
        startDate: today,
        endDate: today,
        categoryIds: ["filter-category-a", "filter-category-a"],
      },
      staffContext(),
    ),
  ).rejects.toThrow("Product category filter IDs must be unique");
  const moreThanTwentyCategories = await operation.run(
    {
      startDate: today,
      endDate: today,
      groupBy: "product",
      categoryIds: wideCategoryIds,
      categoryMatch: "all",
    },
    staffContext(),
  );
  expect(moreThanTwentyCategories.items).toMatchObject([
    { productId: "category-filter-product-both", itemsSold: 1, netSales: 1000 },
  ]);
  const wideFilteredCsv = await csvOperation.run(
    {
      startDate: today,
      endDate: today,
      categoryIds: wideCategoryIds,
      categoryMatch: "all",
    },
    staffContext(),
  );
  if (!wideFilteredCsv || typeof wideFilteredCsv !== "object" || !("csv" in wideFilteredCsv)) {
    throw new Error("Expected a ready CSV for the category filter with more than twenty IDs");
  }
  expect(wideFilteredCsv.csv).toContain("category-filter-product-both-variant");
  expect(wideFilteredCsv.csv).not.toContain("category-filter-product-a-variant");
});

it("compares selected product totals by currency independently of the visible product filter", async () => {
  const placedAt = new Date().toISOString();
  const today = placedAt.slice(0, 10);
  await commitDocument(
    "product",
    "comparison-product-a",
    { title: "Comparison Product A", published: true },
    { ctx: context },
  );
  await commitDocument(
    "product",
    "comparison-product-b",
    { title: "Comparison Product B", published: true },
    { ctx: context },
  );
  await commitDocument(
    "product",
    "comparison-product-no-sales",
    { title: "Comparison Product With No Sales", published: true },
    { ctx: context },
  );
  await commitDocument(
    "product",
    "comparison-product-unselected",
    { title: "Unselected Product", published: true },
    { ctx: context },
  );
  await writeVariant("comparison-variant-a-usd", { product: "comparison-product-a" });
  await writeVariant("comparison-variant-a-eur", {
    product: "comparison-product-a",
    currency: "EUR",
    priceCents: 900,
  });
  await writeVariant("comparison-variant-b-usd", { product: "comparison-product-b" });
  await writeVariant("comparison-variant-unselected-usd", {
    product: "comparison-product-unselected",
  });
  await order("comparison-product-order-a-usd", {
    placedAt,
    amount: 2000,
    items: [{ variantId: "comparison-variant-a-usd", quantity: 2, unitAmount: 1000 }],
    pricingSnapshot: { currency: "USD" },
  });
  await order("comparison-product-order-a-eur", {
    placedAt,
    amount: 900,
    currency: "EUR",
    items: [{ variantId: "comparison-variant-a-eur", quantity: 1, unitAmount: 900 }],
    pricingSnapshot: { currency: "EUR" },
  });
  await order("comparison-product-order-b-usd", {
    placedAt,
    amount: 3000,
    items: [{ variantId: "comparison-variant-b-usd", quantity: 3, unitAmount: 1000 }],
    pricingSnapshot: { currency: "USD" },
  });
  await order("comparison-product-order-unselected", {
    placedAt,
    amount: 4000,
    items: [{ variantId: "comparison-variant-unselected-usd", quantity: 4, unitAmount: 1000 }],
    pricingSnapshot: { currency: "USD" },
  });
  const operation = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders: async () => ({
      orderIds: [
        "comparison-product-order-a-usd",
        "comparison-product-order-a-eur",
        "comparison-product-order-b-usd",
        "comparison-product-order-unselected",
      ],
      nextCursor: null,
    }),
  }).find(({ name }) => name === "tancommerceGetProductSalesReport");
  if (!operation || operation.name !== "tancommerceGetProductSalesReport") {
    throw new Error("Product sales report operation was not registered");
  }

  const result = await operation.run(
    {
      startDate: today,
      endDate: today,
      groupBy: "product",
      search: "no matching sold title",
      comparisonProductIds: [
        "comparison-product-a",
        "comparison-product-b",
        "comparison-product-no-sales",
      ],
    },
    staffContext(),
  );

  expect(result).toMatchObject({
    groupBy: "product",
    items: [],
    comparisonItems: [
      {
        productId: "comparison-product-b",
        productTitle: "Comparison Product B",
        currency: "USD",
        itemsSold: 3,
        netSales: 3000,
        orders: 1,
      },
      {
        productId: "comparison-product-a",
        productTitle: "Comparison Product A",
        currency: "USD",
        itemsSold: 2,
        netSales: 2000,
        orders: 1,
      },
      {
        productId: "comparison-product-a",
        productTitle: "Comparison Product A",
        currency: "EUR",
        itemsSold: 1,
        netSales: 900,
        orders: 1,
      },
    ],
  });
  expect(JSON.stringify(result)).not.toContain("comparison-product-order");
  expect(result.comparisonItems).not.toContainEqual(
    expect.objectContaining({ productId: "comparison-product-unselected" }),
  );
  const chartResult = await operation.run(
    {
      startDate: today,
      endDate: today,
      groupBy: "product",
      comparisonProductIds: [
        "comparison-product-a",
        "comparison-product-b",
        "comparison-product-no-sales",
      ],
    },
    staffContext(),
  );
  expect(chartResult).toMatchObject({
    dailyTotalsByProduct: [
      {
        productId: "comparison-product-a",
        currency: "EUR",
        itemsSold: 1,
        netSales: 900,
        orders: 1,
      },
      {
        productId: "comparison-product-a",
        currency: "USD",
        itemsSold: 2,
        netSales: 2000,
        orders: 1,
      },
      {
        productId: "comparison-product-b",
        currency: "USD",
        itemsSold: 3,
        netSales: 3000,
        orders: 1,
      },
    ],
    hourlyTotalsByProductSlot: expect.arrayContaining([
      expect.objectContaining({
        totalsByProductCurrency: [
          {
            productId: "comparison-product-a",
            currency: "EUR",
            itemsSold: 1,
            netSales: 900,
            orders: 1,
          },
          {
            productId: "comparison-product-a",
            currency: "USD",
            itemsSold: 2,
            netSales: 2000,
            orders: 1,
          },
          {
            productId: "comparison-product-b",
            currency: "USD",
            itemsSold: 3,
            netSales: 3000,
            orders: 1,
          },
        ],
      }),
    ]),
  });
  expect(JSON.stringify(chartResult)).not.toContain("comparison-product-order");
  const filteredChartResult = await operation.run(
    {
      startDate: today,
      endDate: today,
      groupBy: "product",
      search: "no matching sold title",
      comparisonProductIds: ["comparison-product-a", "comparison-product-b"],
    },
    staffContext(),
  );
  expect(filteredChartResult).toHaveProperty("dailyTotalsByProduct", []);
  expect(filteredChartResult).toHaveProperty("hourlyTotalsByProductSlot");
  expect(JSON.stringify(filteredChartResult)).not.toContain('"totalsByProductCurrency":[{');
  await expect(
    operation.run(
      {
        startDate: today,
        endDate: today,
        groupBy: "product",
        comparisonProductIds: ["comparison-product-a", "comparison-product-a"],
      },
      staffContext(),
    ),
  ).rejects.toThrow("Product comparison IDs must be unique");
  await expect(
    operation.run(
      {
        startDate: today,
        endDate: today,
        comparisonProductIds: ["comparison-product-a"],
      },
      staffContext(),
    ),
  ).rejects.toThrow("Product comparisons are available only for product totals.");
  await expect(
    operation.run(
      {
        startDate: today,
        endDate: today,
        groupBy: "product",
        comparisonProductIds: Array.from({ length: 21 }, (_, index) => `comparison-${index}`),
      },
      staffContext(),
    ),
  ).rejects.toThrow();
});

it("searches staff-readable products for comparison, including products with no sales", async () => {
  await commitDocument(
    "product",
    "picker-product-home",
    { title: "Home Mug", published: false },
    { ctx: context },
  );
  await commitDocument(
    "product",
    "picker-product-ceramics",
    { title: "Ceramics Bowl", published: false },
    { ctx: context },
  );
  const listAuthorizedOrders = vi.fn(async () => ({ orderIds: [], nextCursor: null }));
  const operation = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders,
  }).find(({ name }) => name === "tancommerceSearchProductSalesReportProducts");
  if (!operation || operation.name !== "tancommerceSearchProductSalesReportProducts") {
    throw new Error("Product comparison picker operation was not registered");
  }

  const result = await operation.run(
    { search: "HOME", selectedProductIds: ["picker-product-home", "picker-product-missing"] },
    staffEditContext(),
  );

  expect(result).toEqual({
    items: [{ id: "picker-product-home", name: "Home Mug" }],
    selected: [{ id: "picker-product-home", name: "Home Mug" }],
    missingSelectedIds: ["picker-product-missing"],
    nextCursor: null,
  });
  expect(JSON.stringify(result)).not.toContain("picker-product-ceramics");
  expect(listAuthorizedOrders).not.toHaveBeenCalled();
});

it("pages product comparison options and rejects unauthorized or duplicate selections", async () => {
  for (let index = 0; index < 51; index += 1) {
    await commitDocument(
      "product",
      `picker-product-page-${index.toString().padStart(2, "0")}`,
      { title: `Picker Product Page ${index.toString().padStart(2, "0")}`, published: false },
      { ctx: context },
    );
  }
  const operation = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders: async () => ({ orderIds: [], nextCursor: null }),
  }).find(({ name }) => name === "tancommerceSearchProductSalesReportProducts");
  if (!operation || operation.name !== "tancommerceSearchProductSalesReportProducts") {
    throw new Error("Product comparison picker operation was not registered");
  }

  const firstPage = await operation.run({ search: "Picker Product Page" }, staffEditContext());
  const secondPage = await operation.run(
    { search: "Picker Product Page", cursor: firstPage.nextCursor ?? undefined },
    staffEditContext(),
  );
  expect(firstPage.items).toHaveLength(50);
  expect(firstPage.nextCursor).toBeTruthy();
  expect(firstPage.items).not.toContainEqual({
    id: "picker-product-page-50",
    name: "Picker Product Page 50",
  });
  expect(secondPage.items).toHaveLength(1);
  expect(secondPage.items[0]).toEqual({
    id: "picker-product-page-50",
    name: "Picker Product Page 50",
  });
  expect(secondPage.nextCursor).toBeNull();
  await expect(
    operation.run(
      { search: "Different search", cursor: firstPage.nextCursor ?? undefined },
      staffEditContext(),
    ),
  ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  await expect(
    operation.run(
      { selectedProductIds: ["picker-product-page-00", "picker-product-page-00"] },
      staffEditContext(),
    ),
  ).rejects.toThrow("Selected product IDs must be unique");
  await expect(
    operation.run(
      { selectedProductIds: Array.from({ length: 21 }, (_, index) => `picker-product-${index}`) },
      staffEditContext(),
    ),
  ).rejects.toThrow();
  await expect(operation.run({}, { ...staffEditContext(), actor: "mcp" })).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
  await expect(
    operation.run(
      {},
      { ...staffEditContext(), session: { ...staffEditContext().session, permissions: [] } },
    ),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
});

it("reports current tracked and untracked stock states beside variant sales", async () => {
  const placedAt = new Date().toISOString();
  const today = placedAt.slice(0, 10);
  await commitDocument(
    "product",
    "stock-product",
    { title: "Stock product", backorders: "notify", published: true },
    { ctx: context },
  );
  await writeVariant("stock-positive", {
    product: "stock-product",
    trackInventory: true,
    inventory: 4,
    backorders: "inherit",
  });
  await writeVariant("stock-empty", {
    product: "stock-product",
    trackInventory: true,
    inventory: 0,
    backorders: "no",
  });
  await writeVariant("stock-backorder", {
    product: "stock-product",
    trackInventory: true,
    inventory: 0,
    backorders: "inherit",
  });
  await writeVariant("stock-untracked", {
    product: "stock-product",
    trackInventory: false,
    inventory: 8,
    stockStatus: "out_of_stock",
  });
  await order("product-sales-stock-order", {
    placedAt,
    amount: 400,
    items: [
      { variantId: "stock-positive", quantity: 1, unitAmount: 100 },
      { variantId: "stock-empty", quantity: 1, unitAmount: 100 },
      { variantId: "stock-backorder", quantity: 1, unitAmount: 100 },
      { variantId: "stock-untracked", quantity: 1, unitAmount: 100 },
    ],
    pricingSnapshot: { currency: "USD" },
  });
  const operation = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders: async () => ({
      orderIds: ["product-sales-stock-order"],
      nextCursor: null,
    }),
  }).find(({ name }) => name === "tancommerceGetProductSalesReport");
  if (!operation || operation.name !== "tancommerceGetProductSalesReport") {
    throw new Error("Product sales report operation was not registered");
  }

  const result = await operation.run({ startDate: today, endDate: today }, staffContext());

  expect(result.items).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        variantId: "stock-positive",
        stockState: "tracked",
        stockQuantity: 4,
        stockStatus: "in_stock",
      }),
      expect.objectContaining({
        variantId: "stock-empty",
        stockState: "tracked",
        stockQuantity: 0,
        stockStatus: "out_of_stock",
      }),
      expect.objectContaining({
        variantId: "stock-backorder",
        stockState: "tracked",
        stockQuantity: 0,
        stockStatus: "on_backorder",
      }),
      expect.objectContaining({
        variantId: "stock-untracked",
        stockState: "untracked",
        stockQuantity: null,
        stockStatus: "out_of_stock",
      }),
    ]),
  );
});

it("keeps variant sales visible when current stock fields are malformed", async () => {
  const placedAt = new Date().toISOString();
  const today = placedAt.slice(0, 10);
  await commitDocument(
    "product",
    "malformed-stock-product",
    { title: "Mug", published: true },
    {
      ctx: context,
    },
  );
  await writeVariant("malformed-stock-variant", {
    product: "malformed-stock-product",
    trackInventory: true,
    inventory: 3,
  });
  await order("malformed-stock-order", {
    placedAt,
    amount: 1000,
    items: [{ variantId: "malformed-stock-variant", quantity: 1, unitAmount: 1000 }],
    pricingSnapshot: { currency: "USD" },
  });
  const storage = await getStorage();
  const originalReadDocuments = storage.getDocuments.bind(storage);
  const readDocuments = vi.spyOn(storage, "getDocuments");
  readDocuments.mockImplementation(async (...input) => {
    const rows = await originalReadDocuments(...input);
    if (input[0] !== "product_variant") {
      return rows;
    }
    return rows.map((row) =>
      row.id === "malformed-stock-variant" ? { ...row, doc: { ...row.doc, inventory: -1 } } : row,
    );
  });
  const operation = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders: async () => ({ orderIds: ["malformed-stock-order"], nextCursor: null }),
  }).find(({ name }) => name === "tancommerceGetProductSalesReport");
  if (!operation || operation.name !== "tancommerceGetProductSalesReport") {
    throw new Error("Product sales report operation was not registered");
  }

  const result = await operation.run({ startDate: today, endDate: today }, staffContext());

  expect(result.items).toEqual([
    expect.objectContaining({
      variantId: "malformed-stock-variant",
      itemsSold: 1,
      netSales: 1000,
      stockState: "unavailable",
      stockQuantity: null,
      stockStatus: null,
    }),
  ]);
});

it("fails closed when a product sales report category relation cannot be resolved", async () => {
  const placedAt = new Date().toISOString();
  const today = placedAt.slice(0, 10);
  await commitDocument(
    "product_category",
    "deleted-category",
    { name: "Deleted Category", slug: "deleted-category", published: false },
    { ctx: context },
  );
  await commitDocument(
    "product",
    "missing-category-product",
    { title: "Missing Category Product", categories: ["deleted-category"], published: true },
    { ctx: context },
  );
  await writeVariant("missing-category-variant", { product: "missing-category-product" });
  await order("missing-category-order", {
    placedAt,
    items: [{ variantId: "missing-category-variant", quantity: 1, unitAmount: 1000 }],
    pricingSnapshot: { currency: "USD" },
  });
  await (await getStorage()).deleteDocument("product_category", "deleted-category");
  const operation = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders: async () => ({
      orderIds: ["missing-category-order"],
      nextCursor: null,
    }),
  }).find(({ name }) => name === "tancommerceGetProductSalesReport");
  if (!operation || operation.name !== "tancommerceGetProductSalesReport") {
    throw new Error("Product sales report operation was not registered");
  }

  await expect(operation.run({ startDate: today, endDate: today }, staffContext())).rejects.toThrow(
    "Product sales report category lookup is unavailable.",
  );
});

it("filters product sales rows and CSV by exact product ID when titles collide", async () => {
  const placedAt = new Date().toISOString();
  const today = placedAt.slice(0, 10);
  await commitDocument(
    "product",
    "same-title-product-a",
    { title: "Twin Product", published: true },
    { ctx: context },
  );
  await commitDocument(
    "product",
    "same-title-product-b",
    { title: "Twin Product", published: true },
    { ctx: context },
  );
  await writeVariant("same-title-variant-a", { product: "same-title-product-a" });
  await writeVariant("same-title-variant-b", { product: "same-title-product-b" });
  await order("same-title-order-a", {
    placedAt,
    amount: 1000,
    items: [{ variantId: "same-title-variant-a", quantity: 1, unitAmount: 1000 }],
    pricingSnapshot: { currency: "USD" },
  });
  await order("same-title-order-b", {
    placedAt,
    amount: 2000,
    items: [{ variantId: "same-title-variant-b", quantity: 1, unitAmount: 2000 }],
    pricingSnapshot: { currency: "USD" },
  });
  const listAuthorizedOrders = vi.fn(async () => ({
    orderIds: ["same-title-order-a", "same-title-order-b"],
    nextCursor: null,
  }));
  const operations = orderAdministrationOps({ authorize: async () => true, listAuthorizedOrders });
  const reportOperation = operations.find(
    ({ name }) => name === "tancommerceGetProductSalesReport",
  );
  const csvOperation = operations.find(
    ({ name }) => name === "tancommerceExportProductSalesReportCsv",
  );
  if (
    !reportOperation ||
    reportOperation.name !== "tancommerceGetProductSalesReport" ||
    !csvOperation ||
    csvOperation.name !== "tancommerceExportProductSalesReportCsv"
  ) {
    throw new Error("Product sales report operations were not registered");
  }

  const report = await reportOperation.run(
    { startDate: today, endDate: today, productId: "same-title-product-a" },
    staffContext(),
  );
  expect(report.items).toEqual([
    expect.objectContaining({
      productId: "same-title-product-a",
      productTitle: "Twin Product",
      variantId: "same-title-variant-a",
    }),
  ]);

  const csv = await csvOperation.run(
    { startDate: today, endDate: today, productId: "same-title-product-a" },
    staffContext(),
  );
  if (!csv || typeof csv !== "object" || !("csv" in csv)) {
    throw new Error("Expected a product sales CSV response");
  }
  expect(csv.csv).toContain("same-title-variant-a");
  expect(csv.csv).not.toContain("same-title-variant-b");
  expect(csv.csv).toContain(
    `report,${today},${today},UTC,order_placement,refund_event_date,true,2,0,0,,same-title-product-a,,,itemsSold,desc`,
  );
  expect(csv.csv).not.toContain("same-title-order-a");
  expect(csv.csv).not.toContain("same-title-order-b");
});

it("exports a staff-authorized product sales CSV without order, customer, or provider identifiers", async () => {
  const placedAt = new Date().toISOString();
  const today = placedAt.slice(0, 10);
  await writeVariant("csv-widget-blue");
  await order("csv-private-order", {
    placedAt,
    amount: 4500,
    items: [{ variantId: "csv-widget-blue", quantity: 2, unitAmount: 2500 }],
    pricingSnapshot: {
      currency: "USD",
      adjustments: { discount: 500 },
      coupon: { discount: 500, lineDiscounts: [{ variantId: "csv-widget-blue", amount: 500 }] },
    },
    refundLedger: { orderId: "csv-private-order", entries: [] },
  });
  const authorize = vi.fn(
    async ({ orderId }: { orderId: string }) => orderId === "csv-private-order",
  );
  const listAuthorizedOrders = vi.fn(async () => ({
    orderIds: ["csv-private-order"],
    nextCursor: null,
  }));
  const operation = orderAdministrationOps({ authorize, listAuthorizedOrders }).find(
    ({ name }) => name === "tancommerceExportProductSalesReportCsv",
  );

  if (!operation || operation.name !== "tancommerceExportProductSalesReportCsv") {
    throw new Error("Product sales CSV export operation was not registered");
  }
  const result = await operation.run(
    { startDate: today, endDate: today, search: "Mug", sortBy: "product", direction: "asc" },
    staffContext(),
  );

  expect(result).toMatchObject({
    status: "ready",
    fileName: `tancommerce-product-sales-${today}-${today}.csv`,
    rowCount: 1,
    complete: true,
    ordersIncluded: 1,
  });
  if (
    !result ||
    typeof result !== "object" ||
    !("csv" in result) ||
    typeof result.csv !== "string"
  ) {
    throw new Error("Expected a product sales CSV response");
  }
  const csv = result.csv;
  expect(csv).toContain(
    `product,${today},${today},UTC,order_placement,refund_event_date,true,1,0,0,Mug,,,,product,asc`,
  );
  expect(csv).toContain("csv-widget-blue,mug,Mug,CSV-WIDGET-BLUE,USD,2,4500,1");
  expect(csv).not.toContain("csv-private-order");
  expect(csv).not.toContain("csv-private-order@example.test");
  expect(csv).not.toContain("pi_private_csv-private-order");
  expect(authorize).toHaveBeenCalledWith(expect.objectContaining({ orderId: "csv-private-order" }));

  const productResult = await operation.run(
    {
      startDate: today,
      endDate: today,
      search: "Mug",
      groupBy: "product",
      sortBy: "product",
      direction: "asc",
    },
    staffContext(),
  );
  expect(productResult).toMatchObject({
    status: "ready",
    fileName: `tancommerce-product-sales-by-product-${today}-${today}.csv`,
    rowCount: 1,
    complete: true,
  });
  if (
    !productResult ||
    typeof productResult !== "object" ||
    !("csv" in productResult) ||
    typeof productResult.csv !== "string"
  ) {
    throw new Error("Expected a product totals CSV response");
  }
  expect(productResult.csv).toContain("product_id,product_title,sku,currency,variations_sold");
  expect(productResult.csv).toContain("mug,Mug,CSV-WIDGET-BLUE,USD,1,2,4500,1");
  expect(productResult.csv).not.toContain("csv-widget-blue");
  expect(productResult.csv).not.toContain("csv-private-order");
  expect(productResult.csv).not.toContain("csv-private-order@example.test");
  expect(productResult.csv).not.toContain("pi_private_csv-private-order");
});

it("accepts product SKU sorting and rejects product sales CSV grouping mismatches", async () => {
  const listAuthorizedOrders = vi.fn(async () => ({ orderIds: [], nextCursor: null }));
  const operation = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders,
  }).find(({ name }) => name === "tancommerceExportProductSalesReportCsv");

  if (!operation || operation.name !== "tancommerceExportProductSalesReportCsv") {
    throw new Error("Product sales CSV export operation was not registered");
  }

  const productSkuExport = await operation.run(
    {
      startDate: "2026-12-20",
      endDate: "2026-12-20",
      groupBy: "product",
      sortBy: "sku",
    },
    staffContext(),
  );
  expect(productSkuExport).toMatchObject({ status: "ready" });
  expect(listAuthorizedOrders).toHaveBeenCalledTimes(1);
  await expect(
    operation.run(
      {
        startDate: "2026-12-20",
        endDate: "2026-12-20",
        groupBy: "variant",
        sortBy: "variationsSold",
      },
      staffContext(),
    ),
  ).rejects.toThrow();
  expect(listAuthorizedOrders).toHaveBeenCalledTimes(1);
});

it("exports every matching product-group row across the table page boundary", async () => {
  const placedAt = new Date().toISOString();
  const today = placedAt.slice(0, 10);
  const orderIds = Array.from({ length: 26 }, (_, index) => `product-csv-page-order-${index}`);

  for (const [index, orderId] of orderIds.entries()) {
    const productId = `product-csv-page-product-${index}`;
    const variantId = `product-csv-page-variant-${index}`;
    await commitDocument(
      "product",
      productId,
      { title: `CSV page product ${index}`, published: true },
      { ctx: context },
    );
    await writeVariant(variantId, { product: productId });
    await order(orderId, {
      placedAt,
      amount: 100,
      items: [{ variantId, quantity: 1, unitAmount: 100 }],
      pricingSnapshot: { currency: "USD", adjustments: { discount: 0 } },
      refundLedger: { orderId, entries: [] },
    });
  }

  const operation = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders: async () => ({ orderIds, nextCursor: null }),
  }).find(({ name }) => name === "tancommerceExportProductSalesReportCsv");
  if (!operation || operation.name !== "tancommerceExportProductSalesReportCsv") {
    throw new Error("Product sales CSV export operation was not registered");
  }

  const result = await operation.run(
    { startDate: today, endDate: today, groupBy: "product", sortBy: "product" },
    staffContext(),
  );

  expect(result).toMatchObject({ status: "ready", rowCount: 26, complete: true });
  if (!result || typeof result !== "object" || !("csv" in result)) {
    throw new Error("Expected a product sales CSV response");
  }
  expect(result.csv.match(/\r\n/g)).toHaveLength(28);
  expect(result.csv).toContain("CSV page product 0");
  expect(result.csv).toContain("CSV page product 25");
});

it("queues a private product sales CSV job for the requesting staff account", async () => {
  setMailAdapter({ send: async () => ({}) });
  const backgroundExport = {
    resolveStaffSession: async (userId: string) =>
      userId === "staff-1" ? staffContext().session : null,
    listAuthorizedOrders: async () => ({ orderIds: [], nextCursor: null }),
    authorize: async () => true,
    urlForJob: (jobId: string) =>
      `https://store.example.test/admin/product-sales-report?exportJob=${jobId}`,
  };
  const operations = orderAdministrationOps(
    {
      authorize: async () => true,
      listAuthorizedOrders: async () => ({ orderIds: [], nextCursor: null }),
      backgroundExport,
    },
    "tancommerce",
  );
  const requestOperation = operations.find(
    ({ name }) => name === "tancommerceRequestProductSalesReportCsvExport",
  );
  const getJobOperation = operations.find(
    ({ name }) => name === "tancommerceGetProductSalesReportCsvExportJob",
  );
  if (
    !requestOperation ||
    requestOperation.name !== "tancommerceRequestProductSalesReportCsvExport" ||
    !getJobOperation ||
    getJobOperation.name !== "tancommerceGetProductSalesReportCsvExportJob"
  ) {
    throw new Error("Background product sales CSV operations were not registered");
  }
  const requestInput = {
    startDate: "2026-12-20",
    endDate: "2026-12-20",
    groupBy: "product" as const,
    requestId: "b7f7d85e-2ce3-461a-bcf7-cd3fd6a8d600",
  };
  const request = await requestOperation.run(requestInput, staffContext());
  const repeatedRequest = await requestOperation.run(requestInput, staffContext());
  expect(repeatedRequest).toEqual(request);
  await expect(
    requestOperation.run({ ...requestInput, search: "different report" }, staffContext()),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  expect(request).toMatchObject({ status: "queued" });
  if (!request || typeof request !== "object" || !("jobId" in request)) {
    throw new Error("Expected a queued product sales report export job");
  }
  const jobId = String(request.jobId);
  const row = await (
    await getStorage()
  ).getDocument(productSalesReportCsvExportJobCollection.name, jobId);
  expect(row?.doc).toMatchObject({
    storeId: "tancommerce",
    requesterId: "staff-1",
    status: "queued",
    published: false,
    failureCode: "none",
  });
  await expect(getJobOperation.run({ jobId }, staffContext())).resolves.toMatchObject({
    status: "queued",
    mailStatus: "pending",
  });
  expect(
    await listAs(publicContext(), {
      collection: productSalesReportCsvExportJobCollection.name,
    }),
  ).toMatchObject({ items: [] });

  await expect(
    getJobOperation.run(
      { jobId },
      {
        ...staffContext(),
        session: { ...staffContext().session, user: { id: "staff-2" } },
      },
    ),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
});

it("processes a queued product sales CSV, emails an idempotent link, and returns it only to its owner", async () => {
  const sent: Array<{ to: string | Array<string>; text: string; idempotencyKey?: string }> = [];
  setMailAdapter({
    send: async (message) => {
      sent.push(message);
      return { id: "mail-product-sales-export" };
    },
  });
  const placedAt = new Date().toISOString();
  const today = placedAt.slice(0, 10);
  await order("product-sales-export-private-order", {
    placedAt,
    items: [{ variantId: "mug-blue", quantity: 2, unitAmount: 2300 }],
    pricingSnapshot: { currency: "USD", adjustments: { discount: 0 } },
    refundLedger: { orderId: "product-sales-export-private-order", entries: [] },
  });
  const backgroundOrderDiscovery = vi.fn(async (_input: { purpose?: "analytics-report" }) => ({
    orderIds: ["product-sales-export-private-order"],
    nextCursor: null,
  }));
  const config = {
    authorize: async () => true,
    listAuthorizedOrders: async () => ({
      orderIds: ["product-sales-export-private-order"],
      nextCursor: null,
    }),
    backgroundExport: {
      resolveStaffSession: async (userId: string) =>
        userId === "staff-1" ? staffContext().session : null,
      listAuthorizedOrders: backgroundOrderDiscovery,
      authorize: async () => true,
      urlForJob: (jobId: string) =>
        `https://store.example.test/admin/product-sales-report?exportJob=${jobId}`,
    },
  };
  const operations = orderAdministrationOps(config, "tancommerce");
  const requestOperation = operations.find(
    ({ name }) => name === "tancommerceRequestProductSalesReportCsvExport",
  );
  const downloadOperation = operations.find(
    ({ name }) => name === "tancommerceDownloadProductSalesReportCsvExport",
  );
  if (
    !requestOperation ||
    requestOperation.name !== "tancommerceRequestProductSalesReportCsvExport" ||
    !downloadOperation ||
    downloadOperation.name !== "tancommerceDownloadProductSalesReportCsvExport"
  ) {
    throw new Error("Background product sales CSV operations were not registered");
  }
  const request = await requestOperation.run(
    {
      startDate: today,
      endDate: today,
      requestId: "9c61d135-3300-4f0f-9bce-31fdcf1be80f",
    },
    staffContext(),
  );
  if (!request || typeof request !== "object" || !("jobId" in request)) {
    throw new Error("Expected a queued product sales report export job");
  }
  const jobId = String(request.jobId);
  const workerNow = Date.now() + 1;
  const processed = await Promise.all([
    processDueProductSalesReportCsvExports("tancommerce", config, workerNow),
    processDueProductSalesReportCsvExports("tancommerce", config, workerNow),
  ]);

  const persistedAfterProcessing = await (
    await getStorage()
  ).getDocument(productSalesReportCsvExportJobCollection.name, jobId);
  expect(persistedAfterProcessing?.doc).toMatchObject({ status: "ready" });
  expect(backgroundOrderDiscovery).toHaveBeenCalledWith(
    expect.objectContaining({ purpose: "analytics-report" }),
  );
  expect(processed.reduce((total, result) => total + result.ready, 0)).toBe(1);
  expect(processed.reduce((total, result) => total + result.emailed, 0)).toBe(1);
  expect(processed.reduce((total, result) => total + result.failed, 0)).toBe(0);
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({
    to: "staff-1@example.test",
    text: expect.stringContaining(`exportJob=${jobId}`),
    idempotencyKey: `tancommerce-product-sales-export-${jobId}`,
  });
  const result = await downloadOperation.run({ jobId }, staffContext());
  expect(result).toMatchObject({ status: "ready", fileName: expect.stringContaining(today) });
  if (!result || typeof result !== "object" || !("csv" in result)) {
    throw new Error("Expected a private CSV download response");
  }
  expect(result.csv).toContain("Archived product");
  expect(result.csv).not.toContain("product-sales-export-private-order");
  await expect(
    downloadOperation.run(
      { jobId },
      {
        ...staffContext(),
        session: { ...staffContext().session, user: { id: "staff-2" } },
      },
    ),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });

  await processDueProductSalesReportCsvExports("tancommerce", config, Date.now() + 2);
  expect(sent).toHaveLength(1);

  const afterSevenDays = Date.now() + 8 * 24 * 60 * 60_000;
  await processDueProductSalesReportCsvExports("tancommerce", config, afterSevenDays);
  const expired = await (
    await getStorage()
  ).getDocument(productSalesReportCsvExportJobCollection.name, jobId);
  expect(expired?.doc).toMatchObject({ status: "expired", csv: "" });
  await expect(downloadOperation.run({ jobId }, staffContext())).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
});

it("queues, processes, emails, and downloads a private category sales CSV", async () => {
  const sent: Array<{ to: string | Array<string>; text: string; idempotencyKey?: string }> = [];
  setMailAdapter({
    send: async (message) => {
      sent.push(message);
      return { id: "mail-category-sales-export" };
    },
  });
  const placedAt = new Date().toISOString();
  const today = placedAt.slice(0, 10);
  await commitDocument(
    "product_category",
    "background-category-mugs",
    { name: "Background Mugs", slug: "background-mugs", published: false },
    { ctx: context },
  );
  await commitDocument(
    "product",
    "background-category-product",
    {
      title: "Background category mug",
      categories: ["background-category-mugs"],
      published: true,
    },
    { ctx: context },
  );
  await writeVariant("background-category-variant", { product: "background-category-product" });
  await order("background-category-private-order", {
    placedAt,
    amount: 2500,
    items: [{ variantId: "background-category-variant", quantity: 1, unitAmount: 2500 }],
    pricingSnapshot: { currency: "USD" },
    refundLedger: { orderId: "background-category-private-order", entries: [] },
  });
  const config = {
    authorize: async () => true,
    listAuthorizedOrders: async () => ({
      orderIds: ["background-category-private-order"],
      nextCursor: null,
    }),
    backgroundExport: {
      resolveStaffSession: async (userId: string) =>
        userId === "staff-1" ? staffContext().session : null,
      listAuthorizedOrders: async () => ({
        orderIds: ["background-category-private-order"],
        nextCursor: null,
      }),
      authorize: async () => true,
      urlForJob: (jobId: string) =>
        `https://store.example.test/admin/product-sales-report?exportJob=${jobId}`,
      urlForCategoryJob: (jobId: string) =>
        `https://store.example.test/admin/category-sales-report?exportJob=${jobId}`,
    },
  };
  const operations = orderAdministrationOps(config, "tancommerce");
  const requestOperation = operations.find(
    ({ name }) => name === "tancommerceRequestCategorySalesReportCsvExport",
  );
  const getOperation = operations.find(
    ({ name }) => name === "tancommerceGetCategorySalesReportCsvExportJob",
  );
  const downloadOperation = operations.find(
    ({ name }) => name === "tancommerceDownloadCategorySalesReportCsvExport",
  );
  const wrongDownloadOperation = operations.find(
    ({ name }) => name === "tancommerceDownloadProductSalesReportCsvExport",
  );
  if (
    !requestOperation ||
    requestOperation.name !== "tancommerceRequestCategorySalesReportCsvExport" ||
    !getOperation ||
    getOperation.name !== "tancommerceGetCategorySalesReportCsvExportJob" ||
    !downloadOperation ||
    downloadOperation.name !== "tancommerceDownloadCategorySalesReportCsvExport" ||
    !wrongDownloadOperation ||
    wrongDownloadOperation.name !== "tancommerceDownloadProductSalesReportCsvExport"
  ) {
    throw new Error("Background category sales CSV operations were not registered");
  }
  const requestInput = {
    startDate: today,
    endDate: today,
    search: "Background",
    sortBy: "category" as const,
    direction: "asc" as const,
    requestId: "61f1785e-d66b-4a3e-a266-f6e26ba79af9",
  };
  const request = await requestOperation.run(requestInput, staffContext());
  expect(await requestOperation.run(requestInput, staffContext())).toEqual(request);
  await expect(
    requestOperation.run({ ...requestInput, search: "different" }, staffContext()),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  expect(request).toMatchObject({ status: "queued" });
  if (!request || typeof request !== "object" || !("jobId" in request)) {
    throw new Error("Expected a queued category sales export job");
  }
  const jobId = String(request.jobId);
  const persisted = await (
    await getStorage()
  ).getDocument(productSalesReportCsvExportJobCollection.name, jobId);
  expect(persisted?.doc).toMatchObject({ reportKind: "category", status: "queued" });

  const processed = await processDueProductSalesReportCsvExports(
    "tancommerce",
    config,
    Date.now() + 1,
  );
  expect(processed).toMatchObject({ ready: 1, emailed: 1, failed: 0 });
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({
    to: "staff-1@example.test",
    text: expect.stringContaining(`/admin/category-sales-report?exportJob=${jobId}`),
    idempotencyKey: `tancommerce-category-sales-export-${jobId}`,
  });
  await expect(getOperation.run({ jobId }, staffContext())).resolves.toMatchObject({
    status: "ready",
    mailStatus: "sent",
  });
  await expect(
    getOperation.run(
      { jobId },
      {
        ...staffContext(),
        session: { ...staffContext().session, user: { id: "staff-2" } },
      },
    ),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(wrongDownloadOperation.run({ jobId }, staffContext())).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
  const downloaded = await downloadOperation.run({ jobId }, staffContext());
  expect(downloaded).toMatchObject({ status: "ready", fileName: expect.stringContaining(today) });
  if (!downloaded || typeof downloaded !== "object" || !("csv" in downloaded)) {
    throw new Error("Expected a private category sales CSV response");
  }
  expect(downloaded.csv).toContain("background-category-mugs,Background Mugs,USD,1,1,2500,1");
  expect(downloaded.csv).not.toContain("background-category-private-order");
  await expect(
    downloadOperation.run(
      { jobId },
      {
        ...staffContext(),
        session: { ...staffContext().session, user: { id: "staff-2" } },
      },
    ),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  const otherStoreGetOperation = orderAdministrationOps(config, "other-store").find(
    ({ name }) => name === "tancommerceGetDownloadReportCsvExportJob",
  );
  const otherStoreDownloadOperation = orderAdministrationOps(config, "other-store").find(
    ({ name }) => name === "tancommerceDownloadDownloadReportCsvExport",
  );
  if (
    !otherStoreGetOperation ||
    otherStoreGetOperation.name !== "tancommerceGetDownloadReportCsvExportJob" ||
    !otherStoreDownloadOperation ||
    otherStoreDownloadOperation.name !== "tancommerceDownloadDownloadReportCsvExport"
  ) {
    throw new Error("Other-store downloads report CSV operations were not registered");
  }
  await expect(otherStoreGetOperation.run({ jobId }, staffContext())).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
  await expect(otherStoreDownloadOperation.run({ jobId }, staffContext())).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
  const expiredAt = Date.now() + 8 * 24 * 60 * 60_000;
  await processDueProductSalesReportCsvExports("tancommerce", config, expiredAt);
  await expect(getOperation.run({ jobId }, staffContext())).resolves.toMatchObject({
    status: "expired",
  });
  const expiredJob = await (
    await getStorage()
  ).getDocument(productSalesReportCsvExportJobCollection.name, jobId);
  expect(expiredJob?.doc).toMatchObject({ status: "expired", csv: "" });
  await expect(downloadOperation.run({ jobId }, staffContext())).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
});

it("queues, processes, emails, and downloads a private recorded-download CSV", async () => {
  const sent: Array<{ to: string | Array<string>; text: string; idempotencyKey?: string }> = [];
  setMailAdapter({
    send: async (message) => {
      sent.push(message);
      return { id: "mail-downloads-report-export" };
    },
  });
  const authorizedAt = new Date().toISOString();
  const today = authorizedAt.slice(0, 10);
  await commitDocument(
    "product",
    "background-download-report-product",
    { title: "Private Guide", categories: [], published: true },
    { ctx: context },
  );
  await commitDocument(
    downloadDeliveryEventCollection.name,
    "background-download-report-event",
    {
      storeId: "tancommerce",
      grantId: "background-download-report-grant",
      orderId: "background-download-report-order",
      productId: "background-download-report-product",
      variantId: "background-download-report-variant",
      fileName: "private-guide.pdf",
      downloadNumber: 2,
      authorizedAt,
      published: false,
    },
    { ctx: context },
  );
  const config = {
    authorize: async () => true,
    listAuthorizedOrders: async () => ({ orderIds: [], nextCursor: null }),
    backgroundExport: {
      resolveStaffSession: async (userId: string) =>
        userId === "staff-1" ? staffContext().session : null,
      listAuthorizedOrders: async () => ({ orderIds: [], nextCursor: null }),
      authorize: async () => true,
      urlForJob: (jobId: string) =>
        `https://store.example.test/admin/product-sales-report?exportJob=${jobId}`,
      urlForCategoryJob: (jobId: string) =>
        `https://store.example.test/admin/category-sales-report?exportJob=${jobId}`,
      urlForDownloadJob: (jobId: string) =>
        `https://store.example.test/admin/download-report?exportJob=${jobId}`,
    },
  };
  const operations = orderAdministrationOps(config, "tancommerce");
  const requestOperation = operations.find(
    ({ name }) => name === "tancommerceRequestDownloadReportCsvExport",
  );
  const getOperation = operations.find(
    ({ name }) => name === "tancommerceGetDownloadReportCsvExportJob",
  );
  const downloadOperation = operations.find(
    ({ name }) => name === "tancommerceDownloadDownloadReportCsvExport",
  );
  const wrongDownloadOperation = operations.find(
    ({ name }) => name === "tancommerceDownloadProductSalesReportCsvExport",
  );
  if (
    !requestOperation ||
    requestOperation.name !== "tancommerceRequestDownloadReportCsvExport" ||
    !getOperation ||
    getOperation.name !== "tancommerceGetDownloadReportCsvExportJob" ||
    !downloadOperation ||
    downloadOperation.name !== "tancommerceDownloadDownloadReportCsvExport" ||
    !wrongDownloadOperation ||
    wrongDownloadOperation.name !== "tancommerceDownloadProductSalesReportCsvExport"
  ) {
    throw new Error("Background downloads report CSV operations were not registered");
  }
  const requestInput = {
    startDate: today,
    endDate: today,
    productSearch: "guide",
    requestId: "7ff36dd5-f58e-444a-a974-645d1116c2e4",
  };
  const request = await requestOperation.run(requestInput, staffContext());
  expect(await requestOperation.run(requestInput, staffContext())).toEqual(request);
  await expect(
    requestOperation.run({ ...requestInput, productSearch: "different" }, staffContext()),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  expect(request).toMatchObject({ status: "queued" });
  if (!request || typeof request !== "object" || !("jobId" in request)) {
    throw new Error("Expected a queued downloads report export job");
  }
  const jobId = String(request.jobId);
  const persisted = await (
    await getStorage()
  ).getDocument(productSalesReportCsvExportJobCollection.name, jobId);
  expect(persisted?.doc).toMatchObject({ reportKind: "downloads", status: "queued" });
  const directExportOperation = operations.find(
    ({ name }) => name === "tancommerceExportDownloadReportCsv",
  );
  if (
    !directExportOperation ||
    directExportOperation.name !== "tancommerceExportDownloadReportCsv"
  ) {
    throw new Error("The direct downloads report CSV operation was not registered");
  }
  await expect(
    directExportOperation.run(
      { startDate: today, endDate: today, productSearch: "guide" },
      staffContext(),
    ),
  ).resolves.toMatchObject({ status: "ready", rowCount: 1 });

  const processed = await processDueProductSalesReportCsvExports(
    "tancommerce",
    config,
    Date.now() + 1,
  );
  const downloadsJob = await (
    await getStorage()
  ).getDocument(productSalesReportCsvExportJobCollection.name, jobId);
  expect(downloadsJob?.doc).toMatchObject({ status: "ready", failureCode: "none" });
  expect(processed).toMatchObject({ ready: 1, emailed: 1, failed: 0 });
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({
    to: "staff-1@example.test",
    text: expect.stringContaining(`/admin/download-report?exportJob=${jobId}`),
    idempotencyKey: `tancommerce-downloads-sales-export-${jobId}`,
  });
  await expect(getOperation.run({ jobId }, staffContext())).resolves.toMatchObject({
    status: "ready",
    mailStatus: "sent",
  });
  await expect(
    getOperation.run(
      { jobId },
      {
        ...staffContext(),
        session: { ...staffContext().session, user: { id: "staff-2" } },
      },
    ),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(wrongDownloadOperation.run({ jobId }, staffContext())).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
  const downloaded = await downloadOperation.run({ jobId }, staffContext());
  expect(downloaded).toMatchObject({ status: "ready", fileName: expect.stringContaining(today) });
  if (!downloaded || typeof downloaded !== "object" || !("csv" in downloaded)) {
    throw new Error("Expected a private downloads report CSV response");
  }
  expect(downloaded.csv).toContain("private-guide.pdf,background-download-report-order,2");
  expect(downloaded.csv).not.toContain("background-download-report-grant");
  await expect(
    downloadOperation.run(
      { jobId },
      {
        ...staffContext(),
        session: { ...staffContext().session, user: { id: "staff-2" } },
      },
    ),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
});

it("fails downloads CSV queue requests closed when the host has no downloads report URL", async () => {
  setMailAdapter({ send: async () => ({}) });
  const operation = orderAdministrationOps(
    {
      authorize: async () => true,
      listAuthorizedOrders: async () => ({ orderIds: [], nextCursor: null }),
      backgroundExport: {
        resolveStaffSession: async (userId: string) =>
          userId === "staff-1" ? staffContext().session : null,
        listAuthorizedOrders: async () => ({ orderIds: [], nextCursor: null }),
        authorize: async () => true,
        urlForJob: (jobId: string) =>
          `https://store.example.test/admin/product-sales-report?exportJob=${jobId}`,
      },
    },
    "tancommerce",
  ).find(({ name }) => name === "tancommerceRequestDownloadReportCsvExport");
  if (!operation || operation.name !== "tancommerceRequestDownloadReportCsvExport") {
    throw new Error("Background downloads CSV request operation was not registered");
  }
  await expect(
    operation.run(
      {
        startDate: "2026-12-20",
        endDate: "2026-12-20",
        requestId: "768cdf3a-b5ef-4111-afd5-f8d9f2ff2995",
      },
      staffContext(),
    ),
  ).rejects.toMatchObject({ code: "NOT_CONFIGURED" });
});

it("does not build a queued downloads CSV after the host revokes staff access", async () => {
  setMailAdapter({ send: async () => ({}) });
  let staffAccess = true;
  const config = {
    authorize: async () => true,
    listAuthorizedOrders: async () => ({ orderIds: [], nextCursor: null }),
    backgroundExport: {
      resolveStaffSession: async (userId: string) =>
        staffAccess && userId === "staff-1" ? staffContext().session : null,
      listAuthorizedOrders: async () => ({ orderIds: [], nextCursor: null }),
      authorize: async () => true,
      urlForJob: (jobId: string) =>
        `https://store.example.test/admin/product-sales-report?exportJob=${jobId}`,
      urlForDownloadJob: (jobId: string) =>
        `https://store.example.test/admin/download-report?exportJob=${jobId}`,
    },
  };
  const operation = orderAdministrationOps(config, "tancommerce").find(
    ({ name }) => name === "tancommerceRequestDownloadReportCsvExport",
  );
  if (!operation || operation.name !== "tancommerceRequestDownloadReportCsvExport") {
    throw new Error("Background downloads CSV request operation was not registered");
  }
  const request = await operation.run(
    {
      startDate: "2026-12-20",
      endDate: "2026-12-20",
      requestId: "c603aa69-bef8-4ebd-bb4e-8bf33f11a116",
    },
    staffContext(),
  );
  if (!request || typeof request !== "object" || !("jobId" in request)) {
    throw new Error("Expected a queued downloads report export job");
  }
  staffAccess = false;

  const processed = await processDueProductSalesReportCsvExports(
    "tancommerce",
    config,
    Date.now() + 1,
  );
  const job = await (
    await getStorage()
  ).getDocument(productSalesReportCsvExportJobCollection.name, String(request.jobId));
  expect(processed).toMatchObject({ ready: 0, failed: 1, emailed: 0 });
  expect(job?.doc).toMatchObject({
    status: "failed",
    failureCode: "authorization_revoked",
    csv: "",
  });
});

it("keeps a ready downloads CSV privately available when email delivery fails", async () => {
  setMailAdapter({
    send: async () => {
      throw new Error("mail provider unavailable");
    },
  });
  const config = {
    authorize: async () => true,
    listAuthorizedOrders: async () => ({ orderIds: [], nextCursor: null }),
    backgroundExport: {
      resolveStaffSession: async (userId: string) =>
        userId === "staff-1" ? staffContext().session : null,
      listAuthorizedOrders: async () => ({ orderIds: [], nextCursor: null }),
      authorize: async () => true,
      urlForJob: (jobId: string) =>
        `https://store.example.test/admin/product-sales-report?exportJob=${jobId}`,
      urlForDownloadJob: (jobId: string) =>
        `https://store.example.test/admin/download-report?exportJob=${jobId}`,
    },
  };
  const operations = orderAdministrationOps(config, "tancommerce");
  const requestOperation = operations.find(
    ({ name }) => name === "tancommerceRequestDownloadReportCsvExport",
  );
  const getOperation = operations.find(
    ({ name }) => name === "tancommerceGetDownloadReportCsvExportJob",
  );
  const downloadOperation = operations.find(
    ({ name }) => name === "tancommerceDownloadDownloadReportCsvExport",
  );
  if (
    !requestOperation ||
    requestOperation.name !== "tancommerceRequestDownloadReportCsvExport" ||
    !getOperation ||
    getOperation.name !== "tancommerceGetDownloadReportCsvExportJob" ||
    !downloadOperation ||
    downloadOperation.name !== "tancommerceDownloadDownloadReportCsvExport"
  ) {
    throw new Error("Background downloads CSV operations were not registered");
  }
  const request = await requestOperation.run(
    {
      startDate: "2026-12-20",
      endDate: "2026-12-20",
      requestId: "29e458bc-974c-4346-9dd7-ef55017b7047",
    },
    staffContext(),
  );
  if (!request || typeof request !== "object" || !("jobId" in request)) {
    throw new Error("Expected a queued downloads report export job");
  }
  const jobId = String(request.jobId);
  const processed = await processDueProductSalesReportCsvExports(
    "tancommerce",
    config,
    Date.now() + 1,
  );
  expect(processed).toMatchObject({ ready: 1, emailed: 0, failed: 0 });
  await expect(getOperation.run({ jobId }, staffContext())).resolves.toMatchObject({
    status: "ready",
    mailStatus: "pending",
    failureCode: "email",
  });
  const downloaded = await downloadOperation.run({ jobId }, staffContext());
  expect(downloaded).toMatchObject({ status: "ready", csv: expect.any(String) });
});

it("fails category CSV queue requests closed when the host has no category report URL", async () => {
  setMailAdapter({ send: async () => ({}) });
  const operations = orderAdministrationOps(
    {
      authorize: async () => true,
      listAuthorizedOrders: async () => ({ orderIds: [], nextCursor: null }),
      backgroundExport: {
        resolveStaffSession: async (userId: string) =>
          userId === "staff-1" ? staffContext().session : null,
        listAuthorizedOrders: async () => ({ orderIds: [], nextCursor: null }),
        authorize: async () => true,
        urlForJob: (jobId: string) =>
          `https://store.example.test/admin/product-sales-report?exportJob=${jobId}`,
      },
    },
    "tancommerce",
  );
  const operation = operations.find(
    ({ name }) => name === "tancommerceRequestCategorySalesReportCsvExport",
  );
  if (!operation || operation.name !== "tancommerceRequestCategorySalesReportCsvExport") {
    throw new Error("Background category sales CSV request operation was not registered");
  }
  await expect(
    operation.run(
      {
        startDate: "2026-12-20",
        endDate: "2026-12-20",
        requestId: "d32f7d96-c2be-4df7-8c04-22e9905e12bf",
      },
      staffContext(),
    ),
  ).rejects.toMatchObject({ code: "NOT_CONFIGURED" });
});

it("fails a queued export closed when the host revokes staff access before processing", async () => {
  setMailAdapter({ send: async () => ({}) });
  let staffAccess = true;
  const resolveStaffSession = async (userId: string) =>
    staffAccess && userId === "staff-1" ? staffContext().session : null;
  const listAuthorizedOrders = vi.fn(async () => ({
    orderIds: ["product-sales-export-revoked-order"],
    nextCursor: null,
  }));
  const config = {
    authorize: async () => true,
    listAuthorizedOrders,
    backgroundExport: {
      resolveStaffSession,
      listAuthorizedOrders,
      authorize: async () => true,
      urlForJob: (jobId: string) =>
        `https://store.example.test/admin/product-sales-report?exportJob=${jobId}`,
    },
  };
  const operations = orderAdministrationOps(config, "tancommerce");
  const requestOperation = operations.find(
    ({ name }) => name === "tancommerceRequestProductSalesReportCsvExport",
  );
  if (
    !requestOperation ||
    requestOperation.name !== "tancommerceRequestProductSalesReportCsvExport"
  ) {
    throw new Error("Background product sales CSV request operation was not registered");
  }
  const request = await requestOperation.run(
    {
      startDate: "2026-12-20",
      endDate: "2026-12-20",
      requestId: "e4c46f9a-94f7-4821-8c81-bcdad4c2d7f2",
    },
    staffContext(),
  );
  if (!request || typeof request !== "object" || !("jobId" in request)) {
    throw new Error("Expected a queued product sales report export job");
  }
  staffAccess = false;

  const processed = await processDueProductSalesReportCsvExports(
    "tancommerce",
    config,
    Date.now() + 1,
  );
  const job = await (
    await getStorage()
  ).getDocument(productSalesReportCsvExportJobCollection.name, String(request.jobId));
  expect(processed).toMatchObject({ ready: 0, failed: 1, emailed: 0 });
  expect(job?.doc).toMatchObject({
    status: "failed",
    failureCode: "authorization_revoked",
    csv: "",
  });
  expect(listAuthorizedOrders).not.toHaveBeenCalled();
});

it("does not retry email delivery after a ready CSV has expired", async () => {
  let deliveryAttempts = 0;
  setMailAdapter({
    send: async () => {
      deliveryAttempts += 1;
      throw new Error("Mail service unavailable");
    },
  });
  const placedAt = new Date().toISOString();
  const today = placedAt.slice(0, 10);
  await order("product-sales-expired-mail-order", {
    placedAt,
    items: [{ variantId: "mug-blue", quantity: 1, unitAmount: 2300 }],
    pricingSnapshot: { currency: "USD", adjustments: { discount: 0 } },
    refundLedger: { orderId: "product-sales-expired-mail-order", entries: [] },
  });
  const config = {
    authorize: async () => true,
    listAuthorizedOrders: async () => ({
      orderIds: ["product-sales-expired-mail-order"],
      nextCursor: null,
    }),
    backgroundExport: {
      resolveStaffSession: async (userId: string) =>
        userId === "staff-1" ? staffContext().session : null,
      listAuthorizedOrders: async () => ({
        orderIds: ["product-sales-expired-mail-order"],
        nextCursor: null,
      }),
      authorize: async () => true,
      urlForJob: (jobId: string) =>
        `https://store.example.test/admin/product-sales-report?exportJob=${jobId}`,
    },
  };
  const requestOperation = orderAdministrationOps(config, "tancommerce").find(
    ({ name }) => name === "tancommerceRequestProductSalesReportCsvExport",
  );
  if (
    !requestOperation ||
    requestOperation.name !== "tancommerceRequestProductSalesReportCsvExport"
  ) {
    throw new Error("Background product sales CSV request operation was not registered");
  }
  const request = await requestOperation.run(
    {
      startDate: today,
      endDate: today,
      requestId: "5b50a24b-c358-47f9-8aab-4df45e23b787",
    },
    staffContext(),
  );
  if (!request || typeof request !== "object" || !("jobId" in request)) {
    throw new Error("Expected a queued product sales report export job");
  }

  await processDueProductSalesReportCsvExports("tancommerce", config, Date.now() + 1);
  expect(deliveryAttempts).toBe(1);
  await processDueProductSalesReportCsvExports(
    "tancommerce",
    config,
    Date.now() + 8 * 24 * 60 * 60_000,
  );
  expect(deliveryAttempts).toBe(1);
  const expired = await (
    await getStorage()
  ).getDocument(productSalesReportCsvExportJobCollection.name, String(request.jobId));
  expect(expired?.doc).toMatchObject({ status: "expired", csv: "" });
});

it("denies product sales CSV export before host discovery when staff access is absent", async () => {
  const listAuthorizedOrders = vi.fn(async () => ({ orderIds: [], nextCursor: null }));
  const operation = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders,
  }).find(({ name }) => name === "tancommerceExportProductSalesReportCsv");

  if (!operation || operation.name !== "tancommerceExportProductSalesReportCsv") {
    throw new Error("Product sales CSV export operation was not registered");
  }
  await expect(
    operation.run(
      { startDate: "2026-12-20", endDate: "2026-12-20" },
      { ...staffContext(), actor: "mcp" },
    ),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(listAuthorizedOrders).not.toHaveBeenCalled();
});

it("exports all matching category rows across report pages without order identifiers", async () => {
  const placedAt = new Date().toISOString();
  const today = placedAt.slice(0, 10);
  const categoryIds = Array.from(
    { length: 21 },
    (_, index) => `csv-category-${index.toString().padStart(2, "0")}`,
  );
  for (const [index, categoryId] of categoryIds.entries()) {
    await commitDocument(
      "product_category",
      categoryId,
      {
        name: `Category ${index.toString().padStart(2, "0")}`,
        slug: categoryId,
        published: false,
      },
      { ctx: context },
    );
  }
  await commitDocument(
    "product",
    "csv-category-product",
    { title: "CSV category product", categories: categoryIds, published: true },
    { ctx: context },
  );
  await writeVariant("csv-category-variant", { product: "csv-category-product" });
  await order("csv-category-private-order", {
    placedAt,
    amount: 2500,
    items: [{ variantId: "csv-category-variant", quantity: 1, unitAmount: 2500 }],
    pricingSnapshot: { currency: "USD" },
    refundLedger: { orderId: "csv-category-private-order", entries: [] },
  });
  const authorize = vi.fn(async ({ orderId }: { orderId: string }) => {
    return orderId === "csv-category-private-order";
  });
  const listAuthorizedOrders = vi.fn(async () => ({
    orderIds: ["csv-category-private-order"],
    nextCursor: null,
  }));
  const operation = orderAdministrationOps({ authorize, listAuthorizedOrders }).find(
    ({ name }) => name === "tancommerceExportCategorySalesReportCsv",
  );
  if (!operation || operation.name !== "tancommerceExportCategorySalesReportCsv") {
    throw new Error("Category sales CSV export operation was not registered");
  }

  const result = await operation.run(
    { startDate: today, endDate: today, search: "Category", sortBy: "category", direction: "asc" },
    staffContext(),
  );

  expect(result).toMatchObject({
    status: "ready",
    fileName: `tancommerce-category-sales-${today}-${today}.csv`,
    rowCount: 21,
    complete: true,
    ordersIncluded: 1,
  });
  if (!result || typeof result !== "object" || !("csv" in result)) {
    throw new Error("Expected a category sales CSV response");
  }
  expect(result.csv).toContain(
    `category,${today},${today},UTC,order_placement,true,1,0,0,Category,,category,asc`,
  );
  expect(result.csv).toContain("csv-category-20,Category 20,USD,1,1,2500,1");
  expect(result.csv).not.toContain("csv-category-private-order");
  expect(result.csv).not.toContain("csv-category-private-order@example.test");
  expect(authorize).toHaveBeenCalledWith(
    expect.objectContaining({ orderId: "csv-category-private-order" }),
  );
});

it("denies category sales CSV export before host discovery when staff access is absent", async () => {
  const listAuthorizedOrders = vi.fn(async () => ({ orderIds: [], nextCursor: null }));
  const operation = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders,
  }).find(({ name }) => name === "tancommerceExportCategorySalesReportCsv");
  if (!operation || operation.name !== "tancommerceExportCategorySalesReportCsv") {
    throw new Error("Category sales CSV export operation was not registered");
  }

  await expect(
    operation.run(
      { startDate: "2026-12-20", endDate: "2026-12-20" },
      { ...staffContext(), actor: "mcp" },
    ),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(listAuthorizedOrders).not.toHaveBeenCalled();
});

it("reports category sales with parent rollups and currency-separated totals", async () => {
  const placedAt = new Date().toISOString();
  const today = placedAt.slice(0, 10);
  await commitDocument(
    "store_settings",
    "week-start",
    { key: "week_start", valueJson: "0", published: false },
    { ctx: context },
  );
  await commitDocument("product", "teapot", { title: "Teapot", published: true }, { ctx: context });
  await writeVariant("mug-blue");
  await writeVariant("teapot-eur", { product: "teapot", currency: "EUR", priceCents: 1000 });
  await commitDocument(
    "product_category",
    "category-home",
    { name: "Home", slug: "home", published: true },
    { ctx: context },
  );
  await commitDocument(
    "product_category",
    "category-ceramics",
    { name: "Ceramics", slug: "ceramics", parent: "category-home", published: true },
    { ctx: context },
  );
  await commitDocument(
    "product",
    "mug",
    { title: "Mug", categories: ["category-ceramics"], published: true },
    { ctx: context },
  );
  await commitDocument(
    "product",
    "teapot",
    { title: "Teapot", categories: ["category-ceramics"], published: true },
    { ctx: context },
  );
  await order("category-sales-order", {
    placedAt,
    amount: 4500,
    items: [{ variantId: "mug-blue", quantity: 2, unitAmount: 2500 }],
    pricingSnapshot: {
      currency: "USD",
      adjustments: { discount: 500 },
      coupon: {
        discount: 500,
        lineDiscounts: [{ variantId: "mug-blue", amount: 500 }],
      },
    },
    refundLedger: { orderId: "category-sales-order", entries: [] },
  });
  await order("category-sales-eur-order", {
    placedAt,
    amount: 1800,
    currency: "EUR",
    items: [{ variantId: "teapot-eur", quantity: 2, unitAmount: 1000 }],
    pricingSnapshot: {
      currency: "EUR",
      adjustments: { discount: 200 },
      coupon: {
        discount: 200,
        lineDiscounts: [{ variantId: "teapot-eur", amount: 200 }],
      },
    },
    refundLedger: { orderId: "category-sales-eur-order", entries: [] },
  });

  const listAuthorizedOrders = vi.fn(async () => ({
    orderIds: ["category-sales-order", "category-sales-eur-order"],
    nextCursor: null,
  }));
  const operations = orderAdministrationOps({ authorize: async () => true, listAuthorizedOrders });
  const operation = operations[10];
  expect(operation?.name).toBe("tancommerceGetCategorySalesReport");
  const result = await operation?.run(
    { startDate: today, endDate: today, sortBy: "category", direction: "asc" },
    staffContext(),
  );

  expect(result).toMatchObject({
    startDate: today,
    endDate: today,
    timeZone: "UTC",
    weekStartsOn: 0,
    dateBasis: "order_placement",
    complete: true,
    totalItems: 4,
    dailyTotalsByCurrency: [
      { date: today, currency: "EUR", itemsSold: 2, netSales: 1800, orders: 1 },
      { date: today, currency: "USD", itemsSold: 2, netSales: 4500, orders: 1 },
    ],
    hourlyTotalsBySlot: expect.arrayContaining([
      expect.objectContaining({
        totalsByCurrency: expect.arrayContaining([
          { currency: "EUR", itemsSold: 2, netSales: 1800, orders: 1 },
          { currency: "USD", itemsSold: 2, netSales: 4500, orders: 1 },
        ]),
      }),
    ]),
    totalsByCurrency: [
      { currency: "EUR", itemsSold: 2, netSales: 1800, orders: 1 },
      { currency: "USD", itemsSold: 2, netSales: 4500, orders: 1 },
    ],
    items: [
      {
        categoryId: "category-ceramics",
        categoryName: "Ceramics",
        currency: "EUR",
        products: 1,
        itemsSold: 2,
        netSales: 1800,
        orders: 1,
      },
      {
        categoryId: "category-ceramics",
        categoryName: "Ceramics",
        currency: "USD",
        products: 1,
        itemsSold: 2,
        netSales: 4500,
        orders: 1,
      },
      {
        categoryId: "category-home",
        categoryName: "Home",
        currency: "EUR",
        products: 1,
        itemsSold: 2,
        netSales: 1800,
        orders: 1,
      },
      {
        categoryId: "category-home",
        categoryName: "Home",
        currency: "USD",
        products: 1,
        itemsSold: 2,
        netSales: 4500,
        orders: 1,
      },
    ],
  });
  expect(JSON.stringify(result)).not.toContain("category-sales-order");
  const pageTwo = await operation?.run(
    {
      startDate: today,
      endDate: today,
      cursor: "2",
      limit: 2,
      sortBy: "category",
      direction: "asc",
    },
    staffContext(),
  );
  expect(pageTwo).toMatchObject({
    totalItems: 4,
    items: [
      { categoryId: "category-home", categoryName: "Home", currency: "EUR" },
      { categoryId: "category-home", categoryName: "Home", currency: "USD" },
    ],
    nextCursor: null,
  });
  const comparison = await operation?.run(
    {
      startDate: today,
      endDate: today,
      comparisonCategoryIds: ["category-home", "category-ceramics"],
      sortBy: "category",
      direction: "asc",
    },
    staffContext(),
  );
  expect(comparison).toMatchObject({
    totalsByCurrency: [
      { currency: "EUR", itemsSold: 2, netSales: 1800, orders: 1 },
      { currency: "USD", itemsSold: 2, netSales: 4500, orders: 1 },
    ],
    comparisonItems: [
      { categoryId: "category-ceramics", categoryName: "Ceramics", currency: "EUR" },
      { categoryId: "category-ceramics", categoryName: "Ceramics", currency: "USD" },
      { categoryId: "category-home", categoryName: "Home", currency: "EUR" },
      { categoryId: "category-home", categoryName: "Home", currency: "USD" },
    ],
  });
  expect(comparison?.items).toHaveLength(4);
  const maximumComparison = await operation?.run(
    {
      startDate: today,
      endDate: today,
      comparisonCategoryIds: [
        "category-home",
        ...Array.from({ length: 19 }, (_, index) => `unused-category-${index}`),
      ],
    },
    staffContext(),
  );
  expect(maximumComparison).toMatchObject({
    comparisonItems: [
      { categoryId: "category-home", categoryName: "Home", currency: "USD" },
      { categoryId: "category-home", categoryName: "Home", currency: "EUR" },
    ],
  });
  await expect(
    operation?.run(
      {
        startDate: today,
        endDate: today,
        comparisonCategoryIds: ["category-home", "category-home"],
      },
      staffContext(),
    ),
  ).rejects.toThrow("Category comparison IDs must be unique");
  await expect(
    operation?.run(
      {
        startDate: today,
        endDate: today,
        comparisonCategoryIds: Array.from({ length: 21 }, (_, index) => `category-${index}`),
      },
      staffContext(),
    ),
  ).rejects.toThrow();
  const filtered = await operation?.run(
    {
      startDate: today,
      endDate: today,
      categoryId: "category-home",
      search: "home",
      sortBy: "category",
      limit: 1,
    },
    staffContext(),
  );
  expect(filtered).toMatchObject({
    totalItems: 2,
    items: [
      {
        categoryId: "category-home",
        categoryName: "Home",
        currency: "EUR",
      },
    ],
    nextCursor: "1",
  });
  expect(listAuthorizedOrders).toHaveBeenCalledTimes(5);
});

it("searches staff-readable categories for comparison, including categories with no sales", async () => {
  await commitDocument(
    "product_category",
    "picker-category-home",
    { name: "Home Decor", slug: "picker-home", published: false },
    { ctx: context },
  );
  await commitDocument(
    "product_category",
    "picker-category-ceramics",
    { name: "Ceramics", slug: "picker-ceramics", published: false },
    { ctx: context },
  );
  const listAuthorizedOrders = vi.fn(async () => ({ orderIds: [], nextCursor: null }));
  const operation = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders,
  }).find(({ name }) => name === "tancommerceSearchCategorySalesReportCategories");
  if (!operation || operation.name !== "tancommerceSearchCategorySalesReportCategories") {
    throw new Error("Category comparison picker operation was not registered");
  }

  const result = await operation.run(
    { search: "HOME", selectedCategoryIds: ["picker-category-home", "picker-category-missing"] },
    staffEditContext(),
  );

  expect(result).toEqual({
    items: [{ id: "picker-category-home", name: "Home Decor" }],
    selected: [{ id: "picker-category-home", name: "Home Decor" }],
    missingSelectedIds: ["picker-category-missing"],
    nextCursor: null,
  });
  expect(JSON.stringify(result)).not.toContain("picker-category-ceramics");
  expect(listAuthorizedOrders).not.toHaveBeenCalled();
});

it("pages category comparison options and rejects unauthorized or duplicate selections", async () => {
  for (let index = 0; index < 51; index += 1) {
    await commitDocument(
      "product_category",
      `picker-page-${index.toString().padStart(2, "0")}`,
      { name: `Picker Page ${index.toString().padStart(2, "0")}`, slug: `picker-page-${index}` },
      { ctx: context },
    );
  }
  const operation = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders: async () => ({ orderIds: [], nextCursor: null }),
  }).find(({ name }) => name === "tancommerceSearchCategorySalesReportCategories");
  if (!operation || operation.name !== "tancommerceSearchCategorySalesReportCategories") {
    throw new Error("Category comparison picker operation was not registered");
  }

  const firstPage = await operation.run({ search: "Picker Page" }, staffEditContext());
  const secondPage = await operation.run(
    { search: "Picker Page", cursor: firstPage.nextCursor ?? undefined },
    staffEditContext(),
  );
  expect(firstPage.items).toHaveLength(50);
  expect(firstPage.nextCursor).toBeTruthy();
  expect(firstPage.items).not.toContainEqual({ id: "picker-page-50", name: "Picker Page 50" });
  expect(secondPage.items).toHaveLength(1);
  expect(secondPage.items[0]).toEqual({ id: "picker-page-50", name: "Picker Page 50" });
  expect(secondPage.nextCursor).toBeNull();
  await expect(
    operation.run(
      { search: "Different search", cursor: firstPage.nextCursor ?? undefined },
      staffEditContext(),
    ),
  ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  await expect(
    operation.run(
      { selectedCategoryIds: ["picker-page-00", "picker-page-00"] },
      staffEditContext(),
    ),
  ).rejects.toThrow("Selected category IDs must be unique");
  await expect(
    operation.run(
      { selectedCategoryIds: Array.from({ length: 21 }, (_, index) => `picker-page-${index}`) },
      staffEditContext(),
    ),
  ).rejects.toThrow();
  await expect(operation.run({}, { ...staffEditContext(), actor: "mcp" })).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
  await expect(
    operation.run(
      {},
      { ...staffEditContext(), session: { ...staffEditContext().session, permissions: [] } },
    ),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
});

it("fails closed when a sold variant is missing from the current catalog", async () => {
  const placedAt = new Date().toISOString();
  const today = placedAt.slice(0, 10);
  await order("category-missing-variant-order", {
    placedAt,
    items: [{ variantId: "deleted-variant", quantity: 1, unitAmount: 1000 }],
    amount: 1000,
    pricingSnapshot: { currency: "USD", adjustments: { discount: 0 } },
    refundLedger: { orderId: "category-missing-variant-order", entries: [] },
  });
  const listAuthorizedOrders = vi.fn(async () => ({
    orderIds: ["category-missing-variant-order"],
    nextCursor: null,
  }));
  const operation = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders,
  })[10];

  await expect(
    operation?.run({ startDate: today, endDate: today }, staffContext()),
  ).rejects.toThrow("category report catalog lookup is unavailable");
  expect(listAuthorizedOrders).toHaveBeenCalledTimes(1);
});

it("fails closed when a product category parent graph contains a cycle", async () => {
  const placedAt = new Date().toISOString();
  const today = placedAt.slice(0, 10);
  await commitDocument(
    "product",
    "cycle-product",
    { title: "Cycle product", published: true },
    { ctx: context },
  );
  await writeVariant("cycle-variant", { product: "cycle-product" });
  await commitDocument(
    "product_category",
    "cycle-a",
    { name: "Cycle A", published: true },
    { ctx: context },
  );
  await commitDocument(
    "product_category",
    "cycle-b",
    { name: "Cycle B", parent: "cycle-a", published: true },
    { ctx: context },
  );
  await commitDocument(
    "product_category",
    "cycle-a",
    { name: "Cycle A", parent: "cycle-b", published: true },
    { ctx: context },
  );
  await commitDocument(
    "product",
    "cycle-product",
    { title: "Cycle product", categories: ["cycle-a"], published: true },
    { ctx: context },
  );
  await order("category-cycle-order", {
    placedAt,
    items: [{ variantId: "cycle-variant", quantity: 1, unitAmount: 1000 }],
    amount: 1000,
    pricingSnapshot: {
      currency: "USD",
      adjustments: { discount: 0 },
    },
    refundLedger: { orderId: "category-cycle-order", entries: [] },
  });
  const listAuthorizedOrders = vi.fn(async () => ({
    orderIds: ["category-cycle-order"],
    nextCursor: null,
  }));
  const operation = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders,
  })[10];

  await expect(
    operation?.run({ startDate: today, endDate: today }, staffContext()),
  ).rejects.toThrow("category report catalog lookup is unavailable");
  expect(listAuthorizedOrders).toHaveBeenCalledTimes(1);
});

it("denies category reports to an API-key scoped staff session before order discovery", async () => {
  const listAuthorizedOrders = vi.fn(async () => ({ orderIds: [], nextCursor: null }));
  const operation = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders,
  })[10];
  const apiKey = staffContext();
  apiKey.session.scope = { apiKeyId: "api-key-1" };

  await expect(
    operation?.run(
      {
        startDate: new Date().toISOString().slice(0, 10),
        endDate: new Date().toISOString().slice(0, 10),
      },
      apiKey,
    ),
  ).rejects.toThrow("access");
  expect(listAuthorizedOrders).not.toHaveBeenCalled();
});

it("rejects product-report discovery failures and API-key order scopes", async () => {
  const today = new Date().toISOString().slice(0, 10);
  const duplicateOrders = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders: async () => ({
      orderIds: ["duplicate-product-order", "duplicate-product-order"],
      nextCursor: null,
    }),
  })[9];
  await expect(
    duplicateOrders.run({ startDate: today, endDate: today }, staffContext()),
  ).rejects.toThrow("product report discovery is unavailable");

  const listAuthorizedOrders = vi.fn(async () => ({ orderIds: [], nextCursor: null }));
  const report = orderAdministrationOps({ authorize: async () => true, listAuthorizedOrders })[9];
  const apiKey = staffContext();
  apiKey.session.scope = { apiKeyId: "api-key-1" };
  await expect(report.run({ startDate: today, endDate: today }, apiKey)).rejects.toThrow("access");
  expect(listAuthorizedOrders).not.toHaveBeenCalled();
});

it("reports host-authorized coupon usage by saved code and currency", async () => {
  const placedAt = new Date().toISOString();
  const today = placedAt.slice(0, 10);
  await order("coupon-sales-usd", {
    placedAt,
    pricingSnapshot: {
      currency: "USD",
      adjustments: { discount: 500 },
      coupon: { code: "SAVE10", discount: 500 },
    },
  });
  await order("coupon-sales-eur", {
    placedAt,
    currency: "EUR",
    pricingSnapshot: {
      currency: "EUR",
      adjustments: { discount: 700 },
      coupon: { code: "SAVE10", discount: 700 },
    },
  });
  await order("coupon-sales-hidden", {
    placedAt,
    customerEmail: "hidden-customer@example.test",
    pricingSnapshot: {
      currency: "USD",
      adjustments: { discount: 900 },
      coupon: { code: "PRIVATE", discount: 900 },
    },
  });

  const authorize = vi.fn(
    async ({ orderId }: { orderId: string }) => orderId !== "coupon-sales-hidden",
  );
  const listAuthorizedOrders = vi.fn(async () => ({
    orderIds: ["coupon-sales-usd", "coupon-sales-eur", "coupon-sales-hidden"],
    nextCursor: null,
  }));
  const operations = orderAdministrationOps({ authorize, listAuthorizedOrders });
  const operation = operations[11];
  expect(operation?.name).toBe("tancommerceGetCouponSalesReport");

  const result = await operation?.run(
    { startDate: today, endDate: today, sortBy: "couponCode", direction: "asc" },
    staffContext(),
  );
  expect(listAuthorizedOrders).toHaveBeenCalledWith(
    expect.objectContaining({ placedAtFrom: `${today}T00:00:00.000Z`, limit: 50 }),
  );
  expect(result).toMatchObject({
    dateBasis: "order_placement",
    complete: true,
    totalsByCurrency: [
      { currency: "EUR", discountedOrders: 1, amountDiscounted: 700 },
      { currency: "USD", discountedOrders: 1, amountDiscounted: 500 },
    ],
    items: [
      { couponCode: "SAVE10", currency: "EUR", orders: 1, amountDiscounted: 700 },
      { couponCode: "SAVE10", currency: "USD", orders: 1, amountDiscounted: 500 },
    ],
  });
  expect(authorize).toHaveBeenCalledTimes(3);
  expect(JSON.stringify(result)).not.toContain("coupon-sales-usd");
  expect(JSON.stringify(result)).not.toContain("hidden-customer@example.test");
  expect(JSON.stringify(result)).not.toContain("pi_private");

  const exact = await operation?.run(
    { startDate: today, endDate: today, couponCode: "save10", limit: 1 },
    staffContext(),
  );
  expect(exact).toMatchObject({
    items: [{ couponCode: "SAVE10", currency: "EUR" }],
    nextCursor: "1",
  });

  const comparison = await operation?.run(
    { startDate: today, endDate: today, couponCodes: ["save10", "private"] },
    staffContext(),
  );
  expect(comparison).toMatchObject({
    totalsByCurrency: [
      { currency: "EUR", discountedOrders: 1, amountDiscounted: 700 },
      { currency: "USD", discountedOrders: 1, amountDiscounted: 500 },
    ],
    items: [
      { couponCode: "SAVE10", currency: "EUR", orders: 1, amountDiscounted: 700 },
      { couponCode: "SAVE10", currency: "USD", orders: 1, amountDiscounted: 500 },
    ],
  });
});

it("rejects unauthorized coupon reports and malformed host discovery", async () => {
  const today = new Date().toISOString().slice(0, 10);
  const operations = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders: async () => ({
      orderIds: ["coupon-duplicate", "coupon-duplicate"],
      nextCursor: null,
    }),
  });
  const operation = operations[11];
  await expect(
    operation.run(
      { startDate: today, endDate: today, couponCodes: ["SAVE10", "save10"] },
      staffContext(),
    ),
  ).rejects.toThrow("Coupon comparison codes must be unique");
  await expect(
    operation.run(
      { startDate: today, endDate: today, couponCode: "SAVE10", couponCodes: ["save10"] },
      staffContext(),
    ),
  ).rejects.toThrow("Coupon comparison codes must be unique");
  await expect(
    operation.run(
      {
        startDate: today,
        endDate: today,
        couponCode: "SAVE10",
        couponCodes: Array.from({ length: 100 }, (_, index) => `CODE-${index}`),
      },
      staffContext(),
    ),
  ).rejects.toThrow("Coupon comparison supports at most 100 codes");
  await expect(operation.run({ startDate: today, endDate: today }, staffContext())).rejects.toThrow(
    "coupon report discovery is unavailable",
  );

  const denied = staffContext();
  denied.session.permissions = [];
  await expect(operation.run({ startDate: today, endDate: today }, denied)).rejects.toThrow(
    "staff order access",
  );
});

it("reconciles a bounded migration plan with an authorized staff order read", async () => {
  await order("migration-order");
  const operation = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders: async () => ({ orderIds: [], nextCursor: null }),
  }).find(({ name }) => name === "tancommerceGetAdminOrder");
  if (!operation || operation.name !== "tancommerceGetAdminOrder") {
    throw new Error("Order operation was not registered.");
  }
  const target = await operation.run({ orderId: "migration-order" }, staffContext());
  const plan = {
    referenceVersion: "11.4.1",
    diagnostics: [{ sourceOrderId: 1, errors: [] }],
    orders: [
      {
        sourceOrderId: 1,
        sourceStatus: "processing",
        currency: "USD",
        total: 4600,
        items: [{ variantId: "mug-blue", quantity: 2, unitAmount: 2300 }],
      },
    ],
  };
  const mapping = [
    {
      sourceOrderId: 1,
      sourceStatus: "processing",
      targetOrderId: "migration-order",
      expectedStatus: "processing",
    },
  ];
  expect(reconcileOrders(plan, mapping, [target])).toMatchObject({
    matches: true,
    matched: 1,
    canCutOver: false,
  });
  const denied = orderAdministrationOps({
    authorize: async () => false,
    listAuthorizedOrders: async () => ({ orderIds: [], nextCursor: null }),
  }).find(({ name }) => name === "tancommerceGetAdminOrder");
  if (!denied || denied.name !== "tancommerceGetAdminOrder") {
    throw new Error("Order operation was not registered.");
  }
  await expect(denied.run({ orderId: "migration-order" }, staffContext())).rejects.toThrow();
});

it("preserves structured extension line details when staff edit the order reference", async () => {
  const items = [
    {
      variantId: "mug-blue",
      quantity: 2,
      unitAmount: 2300,
      extensionDetails: {
        bundle: { components: ["cup", "lid"], quantity: 2 },
        options: [false, 0],
      },
    },
  ];
  await order("reference-order", { checkoutAttemptId: "reference-order", items });
  const storage = await getStorage();
  const before = await storage.getDocument("order", "reference-order");
  const revision = z.int().positive().parse(before?.doc._revision);
  const detail = await readAuthorizedStoreOrder({
    orderId: "reference-order",
    authorize: async () => true,
  });
  expect(detail.items).toMatchObject([{ variantId: "mug-blue", quantity: 2, unitAmount: 2300 }]);
  expect(detail.items[0]).not.toHaveProperty("extensionDetails");
  await expect(
    readAuthorizedStoreOrder({
      orderId: "reference-order",
      authorize: async () => false,
    }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  const authorize = vi.fn(async () => true);
  const operation = orderAdministrationOps({
    authorize,
    listAuthorizedOrders: async () => ({ orderIds: [], nextCursor: null }),
  }).find(({ name }) => name === "tancommerceUpdateAdminOrderReference");
  if (!operation || operation.name !== "tancommerceUpdateAdminOrderReference") {
    throw new Error("Order reference operation is missing.");
  }
  const staff = staffContext();
  const writer: CmsOpContext = {
    ...staff,
    session: {
      ...staff.session,
      permissions: ["content.read", "content.write", "content.publish"],
    },
  };
  const input = { orderId: "reference-order", expectedRevision: revision, reference: "  PO-001  " };
  await expect(operation.run(input, staff)).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(
    operation.run({ ...input, expectedRevision: revision + 1 }, writer),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  expect(await operation.run(input, writer)).toEqual({
    reference: "PO-001",
    revision: revision + 1,
  });
  const after = await storage.getDocument("order", "reference-order");
  expect(after?.doc.items).toEqual(items);
  expect(after?.doc).toMatchObject({
    merchantReference: "PO-001",
    merchantReferenceUpdatedBy: "staff-1",
    amount: 4600,
  });
  await expect(operation.run(input, writer)).rejects.toMatchObject({ code: "CONFLICT" });
  expect(authorize).toHaveBeenCalled();
});

it("rejects unauthorized and structured reference edits without changing the order", async () => {
  await order("reference-denied", { checkoutAttemptId: "reference-denied" });
  const storage = await getStorage();
  const before = await storage.getDocument("order", "reference-denied");
  const revision = z.int().positive().parse(before?.doc._revision);
  const operation = orderAdministrationOps({
    authorize: async () => false,
    listAuthorizedOrders: async () => ({ orderIds: [], nextCursor: null }),
  }).find(({ name }) => name === "tancommerceUpdateAdminOrderReference");
  if (!operation || operation.name !== "tancommerceUpdateAdminOrderReference") {
    throw new Error("Order reference operation is missing.");
  }
  const staff = staffContext();
  const writer: CmsOpContext = {
    ...staff,
    session: {
      ...staff.session,
      permissions: ["content.read", "content.write", "content.publish"],
    },
  };
  const input = { orderId: "reference-denied", expectedRevision: revision, reference: "PO-2" };
  await expect(operation.run(input, writer)).rejects.toMatchObject({ code: "NOT_FOUND" });
  expect(
    orderReferenceInput.safeParse({ ...input, items: [{ extensionDetails: {} }] }).success,
  ).toBe(false);
  expect(orderReferenceInput.safeParse({ ...input, reference: { text: "PO-2" } }).success).toBe(
    false,
  );
  expect((await storage.getDocument("order", "reference-denied"))?.doc).toEqual(before?.doc);
});

it("restricts profit reporting to authorized staff and rechecks order access", async () => {
  await order("profit-visible", {
    placedAt: "2026-12-20T12:00:00.000Z",
    items: [{ variantId: "blue", quantity: 2, unitAmount: 2500, unitCostAmount: 1000 }],
    pricingSnapshot: { currency: "USD" },
  });
  await order("profit-hidden", { placedAt: "2026-12-20T12:00:00.000Z" });
  const authorize = vi.fn(async ({ orderId }: { orderId: string }) => orderId === "profit-visible");
  const listAuthorizedOrders = vi.fn(async () => ({
    orderIds: ["profit-visible", "profit-hidden"],
    nextCursor: null,
  }));
  const operation = orderAdministrationOps({ authorize, listAuthorizedOrders }).find(
    ({ name }) => name === "tancommerceGetOrderProfitReport",
  );
  if (!operation || operation.name !== "tancommerceGetOrderProfitReport") {
    throw new Error("Profit report operation is unavailable.");
  }
  const input = { startDate: "2026-12-20", endDate: "2026-12-20" };
  await expect(operation.run(input, staffContext())).resolves.toMatchObject({
    complete: true,
    totalsByCurrency: [
      { currency: "USD", orders: 1, netSales: 5000, costOfGoods: 2000, grossProfit: 3000 },
    ],
  });
  expect(authorize).toHaveBeenCalledTimes(2);
  expect(listAuthorizedOrders).toHaveBeenCalledWith(
    expect.objectContaining({
      placedAtFrom: "2026-12-20T00:00:00.000Z",
      placedAtBefore: "2026-12-21T00:00:00.000Z",
    }),
  );
  await expect(operation.run(input, { ...staffContext(), actor: "agent" })).rejects.toThrow();
});

it("restricts revenue reporting to authorized staff and rechecks every discovered order", async () => {
  await order("revenue-visible", {
    placedAt: "2026-12-20T12:00:00.000Z",
    amount: 11_900,
    pricingSnapshot: {
      currency: "USD",
      subtotal: 10_000,
      adjustments: {
        discount: 1000,
        tax: 900,
        taxBreakdown: { taxAmount: 900 },
        shipping: 2000,
      },
      coupon: {
        code: "SAVE10",
        discount: 1000,
        lineDiscounts: [{ variantId: "blue", amount: 1000 }],
      },
    },
  });
  await order("revenue-hidden", { placedAt: "2026-12-20T12:00:00.000Z" });
  const authorize = vi.fn(
    async ({ orderId }: { orderId: string }) => orderId === "revenue-visible",
  );
  const listAuthorizedOrders = vi.fn(async () => ({
    orderIds: ["revenue-visible", "revenue-hidden"],
    nextCursor: null,
  }));
  const operation = orderAdministrationOps({ authorize, listAuthorizedOrders }).find(
    ({ name }) => name === "tancommerceGetRevenueReport",
  );
  if (!operation || operation.name !== "tancommerceGetRevenueReport") {
    throw new Error("Revenue report operation is unavailable.");
  }
  await expect(
    operation.run(
      { startDate: "2026-12-20", endDate: "2026-12-20", interval: "day", dateType: "created" },
      staffContext(),
    ),
  ).resolves.toMatchObject({
    complete: true,
    totalsByCurrency: [
      {
        currency: "USD",
        orders: 1,
        itemsSold: 2,
        couponCount: 1,
        grossSales: 10_000,
        coupons: 1000,
        netSales: 9000,
        taxes: 900,
        shipping: 2000,
        totalSales: 11_900,
      },
    ],
  });
  expect(authorize).toHaveBeenCalledTimes(2);
  expect(listAuthorizedOrders).toHaveBeenCalledWith(
    expect.objectContaining({
      placedAtFrom: "2026-12-20T00:00:00.000Z",
      placedAtBefore: "2026-12-21T00:00:00.000Z",
    }),
  );
  await expect(
    operation.run(
      { startDate: "2026-12-20", endDate: "2026-12-20", interval: "day", dateType: "created" },
      { ...staffContext(), actor: "agent" },
    ),
  ).rejects.toThrow();
  await expect(
    operation.run(
      { startDate: "2026-12-20", endDate: "2026-12-20", interval: "week", dateType: "created" },
      staffContext(),
    ),
  ).resolves.toMatchObject({
    interval: "week",
    totalsByInterval: [
      { intervalStart: "2026-12-14", totalsByCurrency: [{ currency: "USD", orders: 1 }] },
    ],
  });
});

it("returns authorized revenue segments by coupon", async () => {
  await order("revenue-coupon-segment", {
    placedAt: "2026-12-20T12:00:00.000Z",
    amount: 9000,
    pricingSnapshot: {
      currency: "USD",
      subtotal: 10_000,
      adjustments: { discount: 1000, tax: 0, shipping: 0, taxBreakdown: { taxAmount: 0 } },
      coupon: {
        code: "SAVE10",
        discount: 1000,
        lineDiscounts: [{ variantId: "blue", amount: 1000 }],
      },
    },
  });
  const authorize = vi.fn(
    async ({ orderId }: { orderId: string }) => orderId === "revenue-coupon-segment",
  );
  const operation = orderAdministrationOps({
    listAuthorizedOrders: async () => ({ orderIds: ["revenue-coupon-segment"], nextCursor: null }),
    authorize,
  }).find(({ name }) => name === "tancommerceGetRevenueReport");
  if (!operation || operation.name !== "tancommerceGetRevenueReport") {
    throw new Error("Revenue report operation is unavailable.");
  }

  await expect(
    operation.run(
      {
        startDate: "2026-12-20",
        endDate: "2026-12-20",
        interval: "day",
        dateType: "created",
        segmentBy: "coupon",
      },
      staffContext(),
    ),
  ).resolves.toMatchObject({
    segments: [
      {
        segmentId: "SAVE10",
        segmentLabel: "SAVE10",
        totalsByCurrency: [{ currency: "USD", orders: 1, coupons: 1000, netSales: 9000 }],
      },
    ],
    totalsByInterval: [
      {
        intervalStart: "2026-12-20",
        segments: [{ segmentId: "SAVE10", totalsByCurrency: [{ currency: "USD", orders: 1 }] }],
      },
    ],
  });
  expect(authorize).toHaveBeenCalledTimes(1);
});

it("discovers revenue by payment date and rechecks the saved paid timestamp", async () => {
  await order("revenue-paid-date", {
    placedAt: "2026-12-20T23:00:00.000Z",
    paidAt: "2026-12-21T01:00:00.000Z",
    amount: 11_900,
    pricingSnapshot: {
      currency: "USD",
      subtotal: 10_000,
      adjustments: { discount: 1000, tax: 900, shipping: 2000, taxBreakdown: { taxAmount: 900 } },
      coupon: {
        code: "SAVE10",
        discount: 1000,
        lineDiscounts: [{ variantId: "blue", amount: 1000 }],
      },
    },
  });
  const listAuthorizedOrders = vi.fn(async () => ({
    orderIds: ["revenue-paid-date"],
    nextCursor: null,
  }));
  const operation = orderAdministrationOps({
    listAuthorizedOrders,
    authorize: async ({ orderId }) => orderId === "revenue-paid-date",
  }).find(({ name }) => name === "tancommerceGetRevenueReport");
  if (!operation || operation.name !== "tancommerceGetRevenueReport") {
    throw new Error("Revenue report operation is unavailable.");
  }
  await expect(
    operation.run(
      { startDate: "2026-12-21", endDate: "2026-12-21", interval: "day", dateType: "paid" },
      staffContext(),
    ),
  ).resolves.toMatchObject({
    dateBasis: "payment_recorded",
    totalsByCurrency: [{ currency: "USD", orders: 1, grossSales: 10_000 }],
    totalsByInterval: [{ intervalStart: "2026-12-21", totalsByCurrency: [{ orders: 1 }] }],
  });
  expect(listAuthorizedOrders).toHaveBeenCalledWith(
    expect.objectContaining({
      paymentWindow: {
        from: "2026-12-21T00:00:00.000Z",
        through: "2026-12-21T23:59:59.999Z",
      },
    }),
  );
});

it("discovers revenue by completion date and uses the saved completion timestamp", async () => {
  await order("revenue-completed-date", {
    placedAt: "2026-12-20T23:00:00.000Z",
    paidAt: "2026-12-21T01:00:00.000Z",
    completedAt: "2026-12-22T08:30:00.000Z",
    status: "fulfilled",
    amount: 11_900,
    pricingSnapshot: {
      currency: "USD",
      subtotal: 10_000,
      adjustments: { discount: 1000, tax: 900, shipping: 2000, taxBreakdown: { taxAmount: 900 } },
      coupon: {
        code: "SAVE10",
        discount: 1000,
        lineDiscounts: [{ variantId: "blue", amount: 1000 }],
      },
    },
  });
  const listAuthorizedOrders = vi.fn(async () => ({
    orderIds: ["revenue-completed-date"],
    nextCursor: null,
  }));
  const operation = orderAdministrationOps({
    listAuthorizedOrders,
    authorize: async ({ orderId }) => orderId === "revenue-completed-date",
  }).find(({ name }) => name === "tancommerceGetRevenueReport");
  if (!operation || operation.name !== "tancommerceGetRevenueReport") {
    throw new Error("Revenue report operation is unavailable.");
  }
  await expect(
    operation.run(
      {
        startDate: "2026-12-22",
        endDate: "2026-12-22",
        interval: "day",
        dateType: "completed",
      },
      staffContext(),
    ),
  ).resolves.toMatchObject({
    dateBasis: "completion_recorded",
    totalsByCurrency: [{ currency: "USD", orders: 1, grossSales: 10_000 }],
    totalsByInterval: [{ intervalStart: "2026-12-22", totalsByCurrency: [{ orders: 1 }] }],
  });
  expect(listAuthorizedOrders).toHaveBeenCalledWith(
    expect.objectContaining({
      completedWindow: {
        from: "2026-12-22T00:00:00.000Z",
        through: "2026-12-22T23:59:59.999Z",
      },
    }),
  );
});

it("discovers older orders with refunds in the requested event-date range", async () => {
  const oldOrderId = "revenue-old-refund-event";
  await order(oldOrderId, {
    placedAt: "2026-11-12T10:00:00.000Z",
    status: "partially_refunded",
    paymentStatus: "partially_refunded",
    refundedAmount: 4600,
    pricingSnapshot: {
      currency: "USD",
      subtotal: 4600,
      adjustments: { discount: 0, tax: 0, shipping: 0, taxBreakdown: { taxAmount: 0 } },
    },
    refundLedger: {
      orderId: oldOrderId,
      entries: [
        {
          requestId: "22222222-2222-4222-8222-222222222222",
          digest: "d".repeat(64),
          actor: "staff-1",
          amount: 4600,
          currency: "USD",
          method: "manual",
          components: {
            items: [{ variantId: "mug-blue", quantity: 2, amount: 4600, taxAmount: 0, taxes: [] }],
            fees: [],
          },
          externalReference: "refund-revenue-old-order",
          status: "recorded",
          createdAt: Date.parse("2026-12-21T12:00:00.000Z"),
          refundedAt: Date.parse("2026-12-21T12:00:00.000Z"),
        },
      ],
    },
  });
  const listAuthorizedOrders = vi.fn(async ({ refundActivity }: { refundActivity?: true }) => ({
    orderIds: refundActivity ? [oldOrderId] : [],
    nextCursor: null,
  }));
  const operation = orderAdministrationOps({
    listAuthorizedOrders,
    authorize: async ({ orderId: authorizedOrderId }) => authorizedOrderId === oldOrderId,
  }).find(({ name }) => name === "tancommerceGetRevenueReport");
  if (!operation || operation.name !== "tancommerceGetRevenueReport") {
    throw new Error("Revenue report operation is unavailable.");
  }

  await expect(
    operation.run(
      { startDate: "2026-12-21", endDate: "2026-12-21", interval: "day", dateType: "created" },
      staffContext(),
    ),
  ).resolves.toMatchObject({
    complete: true,
    totalsByCurrency: [{ currency: "USD", orders: 0, returns: 4600, netSales: -4600 }],
  });
  expect(listAuthorizedOrders).toHaveBeenNthCalledWith(
    1,
    expect.objectContaining({ placedAtFrom: "2026-12-21T00:00:00.000Z" }),
  );
  expect(listAuthorizedOrders).toHaveBeenNthCalledWith(
    2,
    expect.objectContaining({ refundActivity: true }),
  );
});

it("reports rolling net paid revenue by currency and uses the payment date before placement", async () => {
  const now = Date.now();
  const daysAgo = (days: number) => new Date(now - days * 86_400_000).toISOString();
  await order("late-payment", {
    placedAt: daysAgo(40),
    paidAt: daysAgo(3),
    amount: 1400,
    refundedAmount: 300,
  });
  await order("legacy-payment", { placedAt: daysAgo(20), amount: 2600 });
  await order("other-currency", {
    placedAt: daysAgo(2),
    paidAt: daysAgo(1),
    amount: 900,
    currency: "EUR",
  });
  await order("outside", { placedAt: daysAgo(2), paidAt: daysAgo(31), amount: 3000 });
  await order("future", { paidAt: daysAgo(-2), amount: 4000 });
  await order("unpaid", { placedAt: daysAgo(1), paymentStatus: "unpaid", amount: 5000 });
  await order("foreign", { paidAt: daysAgo(1), amount: 6000 });
  const listAuthorizedOrders = vi
    .fn()
    .mockResolvedValueOnce({
      orderIds: ["late-payment", "legacy-payment", "other-currency"],
      nextCursor: "next",
    })
    .mockResolvedValueOnce({
      orderIds: ["outside", "future", "unpaid", "foreign"],
      nextCursor: null,
    });
  const operations = orderAdministrationOps({
    listAuthorizedOrders,
    authorize: async ({ orderId }) => orderId !== "foreign",
  });
  type RevenueOperation = typeof operations extends readonly [...Array<unknown>, infer Last]
    ? Last
    : never;
  const operation = operations.find(
    (op): op is RevenueOperation => op.name === "tancommerceGetOrderRevenueSnapshot",
  );
  if (!operation) {
    throw new Error("Missing revenue operation");
  }
  expect(await operation.run({}, staffContext())).toEqual({
    byCurrency: [
      { currency: "EUR", sevenDay: 900, thirtyDay: 900 },
      { currency: "USD", sevenDay: 1100, thirtyDay: 3700 },
    ],
  });
  expect(listAuthorizedOrders).toHaveBeenLastCalledWith(
    expect.objectContaining({
      cursor: "next",
      paymentWindow: { from: expect.any(String), through: expect.any(String) },
    }),
  );
});

it("reconciles adjusted Woo amounts from host-authorized financial evidence", async () => {
  await order("financial-order", {
    amount: 2750,
    items: [{ variantId: "variant-1", quantity: 2, unitAmount: 1000 }],
    pricingSnapshot: {
      currency: "USD",
      subtotal: 2000,
      payableAmount: 2750,
      adjustments: {
        shipping: 500,
        discount: 200,
        tax: 250,
        fees: [{ name: "Handling", amount: 200, taxAmount: 20 }],
        taxBreakdown: {
          priceBasis: "exclusive",
          taxAmount: 250,
          lines: [{ variantId: "variant-1", taxAmount: 180 }],
          shipping: { taxAmount: 50 },
        },
      },
      coupon: { discount: 200, lineDiscounts: [{ variantId: "variant-1", amount: 200 }] },
    },
  });
  const operations = orderAdministrationOps({
    authorize: async ({ orderId }) => orderId === "financial-order",
    listAuthorizedOrders: async () => ({ orderIds: [], nextCursor: null }),
  });
  const operation = operations.find(
    (entry) => entry.name === "tancommerceGetAdminOrderMigrationEvidence",
  );
  if (!operation || operation.name !== "tancommerceGetAdminOrderMigrationEvidence") {
    throw new Error("Missing migration evidence operation.");
  }
  const evidence = await operation.run({ orderId: "financial-order" }, staffContext());
  expect(evidence).not.toHaveProperty("customerEmail");
  expect(evidence).not.toHaveProperty("providerPaymentIdentity");
  const report = reconcileOrderFinancials({
    source: {
      woocommerceVersion: "11.4.1",
      currencyDecimals: { USD: 2 },
      orders: [
        {
          id: 10,
          prices_include_tax: false,
          status: "processing",
          currency: "USD",
          total: "27.50",
          discount_total: "2.00",
          discount_tax: "0.20",
          shipping_total: "5.00",
          shipping_tax: "0.50",
          total_tax: "2.50",
          refunds: [],
          line_items: [
            {
              product_id: 2,
              variation_id: 0,
              quantity: 2,
              subtotal: "20.00",
              total: "18.00",
              subtotal_tax: "2.00",
              total_tax: "1.80",
            },
          ],
          shipping_lines: [{ total: "5.00", total_tax: "0.50" }],
          fee_lines: [{ name: "Handling", total: "2.00", total_tax: "0.20" }],
          coupon_lines: [{ discount: "2.00", discount_tax: "0.20" }],
        },
      ],
    },
    mappings: {
      variants: [{ productId: 2, variationId: 0, targetVariantId: "variant-1" }],
      orders: [
        {
          sourceOrderId: 10,
          sourceStatus: "processing",
          targetOrderId: "financial-order",
          expectedStatus: "processing",
        },
      ],
    },
    targets: [evidence],
  });
  expect(report).toMatchObject({ matches: true, canCutOver: false });
  await expect(
    operation.run(
      { orderId: "financial-order" },
      {
        ...staffContext(),
        session: { ...staffContext().session, isAuthenticated: false },
      },
    ),
  ).rejects.toThrow();
  const denied = orderAdministrationOps({
    authorize: async () => false,
    listAuthorizedOrders: async () => ({ orderIds: [], nextCursor: null }),
  }).find((entry) => entry.name === "tancommerceGetAdminOrderMigrationEvidence");
  if (!denied || denied.name !== "tancommerceGetAdminOrderMigrationEvidence") {
    throw new Error("Missing operation.");
  }
  await expect(denied.run({ orderId: "financial-order" }, staffContext())).rejects.toThrow();
});

it("queues filtered order CSVs and rechecks every grant when downloading", async () => {
  setMailAdapter({ send: async () => ({}) });
  await order("background-order-a");
  await order("background-order-b");
  let allowed = true;
  const listFilteredOrders = vi.fn(async () => ({
    orderIds: ["background-order-a", "background-order-b"],
    nextCursor: null,
  }));
  const config = {
    authorize: async () => allowed,
    listAuthorizedOrders: async () => ({ orderIds: [], nextCursor: null }),
    backgroundExport: {
      resolveStaffSession: async (id: string) => (id === "staff-1" ? staffContext().session : null),
      listAuthorizedOrders: async () => ({ orderIds: [], nextCursor: null }),
      listFilteredOrders,
      authorize: async () => allowed,
      urlForJob: (id: string) => `https://store.example.test/product?exportJob=${id}`,
      urlForOrderJob: (id: string) => `https://store.example.test/admin/orders?exportJob=${id}`,
    },
  };
  const ops = orderAdministrationOps(config, "tancommerce");
  const request = ops.find(({ name }) => name === "tancommerceRequestOrderCsvExport");
  const status = ops.find(({ name }) => name === "tancommerceGetOrderCsvExportJob");
  const download = ops.find(({ name }) => name === "tancommerceDownloadOrderCsvExport");
  if (
    request?.name !== "tancommerceRequestOrderCsvExport" ||
    status?.name !== "tancommerceGetOrderCsvExportJob" ||
    download?.name !== "tancommerceDownloadOrderCsvExport"
  ) {
    throw new Error("Order export operations missing.");
  }
  const input = {
    requestId: "aa701dce-6ad0-43df-a2e4-cd8750700911",
    kind: "lines" as const,
    filters: { status: "processing" as const },
  };
  const queued = await request.run(input, staffContext());
  expect(await request.run(input, staffContext())).toEqual(queued);
  await expect(request.run({ ...input, kind: "summaries" }, staffContext())).rejects.toMatchObject({
    code: "CONFLICT",
  });
  if (!queued || typeof queued !== "object" || !("jobId" in queued)) {
    throw new Error("Expected a job ID.");
  }
  const jobId = String(queued.jobId);
  await expect(status.run({ jobId }, staffContext())).resolves.toMatchObject({ status: "queued" });
  const results = await Promise.all([
    processDueProductSalesReportCsvExports("tancommerce", config, Date.now() + 1),
    processDueProductSalesReportCsvExports("tancommerce", config, Date.now() + 1),
  ]);
  expect(results.reduce((sum, result) => sum + result.ready, 0)).toBe(1);
  expect(listFilteredOrders).toHaveBeenCalledWith(
    expect.objectContaining({ status: "processing", limit: 50 }),
  );
  const csv = await download.run({ jobId }, staffContext());
  expect(csv).toMatchObject({
    status: "ready",
    fileName: "tancommerce-order-lines.csv",
    csv: expect.stringContaining("TC-background-order-a"),
  });
  expect(JSON.stringify(csv)).not.toContain("@example.test");
  await expect(
    download.run(
      { jobId },
      {
        ...staffContext(),
        session: { ...staffContext().session, user: { id: "staff-2" } },
      },
    ),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  allowed = false;
  await expect(download.run({ jobId }, staffContext())).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
}, 20_000);

it("discovers prior orders so product refunds enter their own report period", async () => {
  await writeVariant("mug-refunded-later");
  await order("product-sales-refund-prior-order", {
    placedAt: "2027-01-20T10:00:00.000Z",
    status: "refunded",
    paymentStatus: "refunded",
    amount: 0,
    refundedAmount: 2250,
    items: [{ variantId: "mug-refunded-later", quantity: 1, unitAmount: 2250 }],
    pricingSnapshot: { currency: "USD" },
    refundLedger: {
      orderId: "product-sales-refund-prior-order",
      entries: [
        {
          requestId: "9c849d49-8d3f-4f57-9bb8-af33f47b60c1",
          digest: "c".repeat(64),
          actor: "staff-1",
          amount: 2250,
          currency: "USD",
          method: "manual",
          components: {
            items: [
              {
                variantId: "mug-refunded-later",
                quantity: 1,
                amount: 2250,
                taxAmount: 0,
                taxes: [],
              },
            ],
            fees: [],
          },
          status: "recorded",
          externalReference: "refund-prior-order",
          createdAt: Date.parse("2027-02-03T12:00:00.000Z"),
          refundedAt: Date.parse("2027-02-03T12:00:00.000Z"),
        },
      ],
    },
  });
  const listAuthorizedOrders = vi.fn(async () => ({
    orderIds: ["product-sales-refund-prior-order"],
    nextCursor: null,
  }));
  const operation = orderAdministrationOps({
    authorize: async () => true,
    listAuthorizedOrders,
  }).find(({ name }) => name === "tancommerceGetProductSalesReport");
  if (!operation || operation.name !== "tancommerceGetProductSalesReport") {
    throw new Error("Product sales report operation was not registered");
  }

  const report = await operation.run(
    { startDate: "2027-02-01", endDate: "2027-02-28" },
    staffContext(),
  );

  expect(listAuthorizedOrders).toHaveBeenCalledWith(
    expect.objectContaining({ placedAtBefore: "2027-03-01T00:00:00.000Z", limit: 50 }),
  );
  expect(listAuthorizedOrders).not.toHaveBeenCalledWith(
    expect.objectContaining({ placedAtFrom: expect.anything() }),
  );
  expect(report).toMatchObject({
    refundAttribution: "refund_event_date",
    totalsByCurrency: [{ currency: "USD", itemsSold: -1, netSales: -2250, orders: 0 }],
    dailyTotalsByCurrency: [
      { date: "2027-02-03", currency: "USD", itemsSold: -1, netSales: -2250, orders: 0 },
    ],
  });
});
