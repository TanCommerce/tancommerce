import { parseStoreSearch, stringifyStoreSearch } from "../src/store-search.ts";
import { normalizeSession } from "@tanstack/cms-core";
import { commitDocument, getStorage } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import {
  starterOrderAdministration,
  starterOrderAdministrationWithBackgroundExport,
  starterOrderRefunds,
} from "../src/order-administration.server.ts";
import { cmsOperation, context, origin } from "./checkout-host-fixture.ts";

const order = (
  id: string,
  orderNumber: string,
  status: "processing" | "fulfilled",
  input?:
    | string
    | {
        amount?: number;
        currency?: string;
        placedAt?: string;
        completedAt?: string;
        paymentStatus?: "paid" | "unpaid" | "no_payment_required";
        salesChannel?: "online" | "pos";
        refundedAmount?: number;
        refundLedger?: unknown;
      },
) =>
  commitDocument(
    "order",
    id,
    {
      checkoutAttemptId: `checkout-${id}`,
      placedAt: "2026-03-08T05:00:00.000Z",
      orderNumber,
      ...(typeof input === "string" ? { customerEmail: input } : null),
      amount: 4600,
      currency: "USD",
      items: [{ variantId: "mug-blue", quantity: 2, unitAmount: 2300 }],
      status,
      paymentStatus: "paid",
      ...(typeof input === "object" ? input : null),
      fulfillmentStatus: "ready",
      published: false,
    },
    { ctx: context },
  );

const staff = normalizeSession({
  id: "admin-staff",
  name: "Store Admin",
  email: "admin@example.test",
  role: "admin",
});

it("exposes host-revalidated staff and tenant-safe callbacks to the background export worker", async () => {
  await order("background-export-authorized-order", "TC-BG-100", "processing");
  const resolveStaffSession = async (userId: string) => (userId === staff.user?.id ? staff : null);
  const administration = starterOrderAdministrationWithBackgroundExport(resolveStaffSession);
  const backgroundExport = administration.backgroundExport;
  const currentStaff = await backgroundExport.resolveStaffSession("admin-staff");
  const revokedStaff = await backgroundExport.resolveStaffSession("revoked-staff");

  expect(currentStaff).toEqual(staff);
  expect(revokedStaff).toBeNull();
  const orderJobLink = new URL(backgroundExport.urlForOrderJob("order-job-1"));
  expect(orderJobLink.pathname).toBe("/admin/orders");
  expect(orderJobLink.searchParams.get("exportJob")).toBe("order-job-1");
  await expect(
    backgroundExport.listFilteredOrders({ session: staff, limit: 10, status: "processing" }),
  ).resolves.toEqual({ orderIds: ["background-export-authorized-order"], nextCursor: null });
  await expect(
    backgroundExport.listFilteredOrders({
      session: { ...staff, scope: { collections: ["product"] } },
      limit: 10,
    }),
  ).resolves.toEqual({ orderIds: [], nextCursor: null });
  const categoryJobUrl = backgroundExport.urlForCategoryJob?.("category-job-1");
  if (!categoryJobUrl) {
    throw new Error("The starter category export URL was not configured");
  }
  const categoryJobLink = new URL(categoryJobUrl);
  expect(categoryJobLink.pathname).toBe("/admin/category-sales-report");
  expect(categoryJobLink.searchParams.get("exportJob")).toBe("category-job-1");
  const downloadsJobUrl = backgroundExport.urlForDownloadJob?.("downloads-job-1");
  if (!downloadsJobUrl) {
    throw new Error("The starter downloads export URL was not configured");
  }
  const downloadsJobLink = new URL(downloadsJobUrl);
  expect(downloadsJobLink.pathname).toBe("/admin/download-report");
  expect(downloadsJobLink.searchParams.get("exportJob")).toBe("downloads-job-1");
  const productOnlyStaff = { ...staff, scope: { collections: ["product"] } };
  await expect(
    backgroundExport.listAuthorizedOrders({
      session: productOnlyStaff,
      limit: 10,
      placedAtFrom: "2026-03-08T00:00:00.000Z",
      placedAtBefore: "2026-03-09T00:00:00.000Z",
    }),
  ).resolves.toEqual({ orderIds: [], nextCursor: null });
  await expect(
    backgroundExport.listAuthorizedOrders({
      session: staff,
      limit: 10,
      placedAtFrom: "2026-03-08T00:00:00.000Z",
      placedAtBefore: "2026-03-09T00:00:00.000Z",
    }),
  ).resolves.toEqual({ orderIds: ["background-export-authorized-order"], nextCursor: null });
  await (
    await getStorage()
  ).transaction(async (transaction) => {
    await expect(
      backgroundExport.authorize({
        session: staff,
        transaction,
        orderId: "background-export-authorized-order",
      }),
    ).resolves.toBe(true);
  });
});

it("filters report orders by their trusted placement time", async () => {
  await order("order-in-range", "TC-200", "processing");
  await commitDocument(
    "order",
    "order-after-range",
    {
      checkoutAttemptId: "checkout-order-after-range",
      placedAt: "2026-03-09T04:00:00.000Z",
      orderNumber: "TC-201",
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
  const result = await starterOrderAdministration.listAuthorizedOrders({
    session: staff,
    request: new Request(origin),
    placedAtFrom: "2026-03-08T05:00:00.000Z",
    placedAtBefore: "2026-03-09T04:00:00.000Z",
    limit: 10,
  });
  expect(result).toEqual({ orderIds: ["order-in-range"], nextCursor: null });
});

it("filters report orders by their recorded completion time", async () => {
  await order("order-completed-in-range", "TC-202", "fulfilled", {
    completedAt: "2026-03-08T23:59:59.999Z",
  });
  await order("order-completed-after-range", "TC-203", "fulfilled", {
    completedAt: "2026-03-09T04:00:00.000Z",
  });
  const result = await starterOrderAdministration.listAuthorizedOrders({
    session: staff,
    request: new Request(origin),
    completedWindow: {
      from: "2026-03-08T05:00:00.000Z",
      through: "2026-03-09T03:59:59.999Z",
    },
    limit: 10,
  });
  expect(result).toEqual({ orderIds: ["order-completed-in-range"], nextCursor: null });
});

it("discovers orders with saved refund activity regardless of placement date", async () => {
  await order("order-refunded-by-amount", "TC-204", "fulfilled", {
    placedAt: "2022-03-08T05:00:00.000Z",
    refundedAmount: 100,
  });
  await commitDocument(
    "order",
    "order-refunded-by-ledger",
    {
      checkoutAttemptId: "checkout-order-refunded-by-ledger",
      placedAt: "2022-03-08T05:00:00.000Z",
      orderNumber: "TC-205",
      amount: 4600,
      currency: "USD",
      items: [{ variantId: "mug-blue", quantity: 2, unitAmount: 2300 }],
      status: "refunded",
      paymentStatus: "refunded",
      refundedAmount: 4600,
      refundLedger: { orderId: "order-refunded-by-ledger", entries: [] },
      fulfillmentStatus: "ready",
      published: false,
    },
    { ctx: context },
  );

  await expect(
    starterOrderAdministration.listAuthorizedOrders({
      session: staff,
      request: new Request(origin),
      refundActivity: true,
      limit: 10,
    }),
  ).resolves.toEqual({
    orderIds: ["order-refunded-by-amount", "order-refunded-by-ledger"],
    nextCursor: null,
  });
});

it("filters and pages single-store orders using CMS storage queries", async () => {
  await order("order-a", "TC-100", "processing");
  await order("order-b", "TC-101", "processing");
  await order("order-c", "TC-102", "fulfilled");
  const request = new Request(origin);

  const first = await starterOrderAdministration.listAuthorizedOrders({
    session: staff,
    request,
    status: "processing",
    search: "TC-10",
    limit: 1,
  });
  expect(first).toEqual({ orderIds: ["order-a"], nextCursor: "order-a" });

  const second = await starterOrderAdministration.listAuthorizedOrders({
    session: staff,
    request,
    status: "processing",
    search: "TC-10",
    cursor: first.nextCursor ?? undefined,
    limit: 1,
  });
  expect(second).toEqual({ orderIds: ["order-b"], nextCursor: null });
});

it("grants the single-store adapter only to staff with content read permission", async () => {
  await order("order-a", "TC-100", "processing");
  const request = new Request(origin);
  const deniedStaff = normalizeSession({
    isAuthenticated: true,
    isAdmin: false,
    user: { id: "recovery-staff", role: "recovery" },
    role: "recovery",
    permissions: [],
  });
  const storage = await getStorage();

  await expect(
    starterOrderAdministration.listAuthorizedOrders({
      session: deniedStaff,
      request,
      limit: 10,
    }),
  ).resolves.toEqual({ orderIds: [], nextCursor: null });

  await storage.transaction(async (transaction) => {
    await expect(
      starterOrderAdministration.authorize({
        session: staff,
        request,
        transaction,
        orderId: "order-a",
      }),
    ).resolves.toBe(true);
    await expect(
      starterOrderAdministration.authorize({
        session: deniedStaff,
        request,
        transaction,
        orderId: "order-a",
      }),
    ).resolves.toBe(false);
  });
});

it("grants refund operations only to publishing staff with the same authorized order", async () => {
  await order("refund-access-order", "TC-REFUND", "processing");
  const readOnly = normalizeSession({
    id: "read-only",
    name: "Order Reader",
    email: "reader@example.test",
    role: "staff",
    permissions: ["content.read"],
  });
  const refundStaff = normalizeSession({
    id: "refund-staff",
    name: "Refund Staff",
    email: "refund@example.test",
    role: "admin",
    permissions: ["content.read", "content.publish"],
  });
  const agent = normalizeSession({
    isAuthenticated: true,
    isAdmin: true,
    user: {
      id: "refund-agent",
      name: "Refund Agent",
      email: "agent@example.test",
    },
    role: "admin",
    permissions: ["content.read", "content.publish"],
    agent: "refund-agent",
  });
  const apiKey = normalizeSession({
    isAuthenticated: true,
    isAdmin: true,
    user: {
      id: "refund-api-key",
      name: "Refund API Key",
      email: "api-key@example.test",
    },
    role: "admin",
    permissions: ["content.read", "content.publish"],
    scope: { apiKeyId: "order-refunds" },
  });
  const outOfScope = normalizeSession({
    isAuthenticated: true,
    isAdmin: true,
    user: {
      id: "refund-out-of-scope",
      name: "Catalog Staff",
      email: "catalog@example.test",
    },
    role: "admin",
    permissions: ["content.read", "content.publish"],
    scope: { collections: ["product"] },
  });
  const storage = await getStorage();

  await storage.transaction(async (transaction) => {
    const authorize = (session: typeof refundStaff) =>
      starterOrderRefunds.authorize({
        session,
        request: new Request(origin),
        transaction,
        orderId: "refund-access-order",
        action: "request_stripe",
      });
    await expect(authorize(readOnly)).resolves.toBe(false);
    await expect(authorize(refundStaff)).resolves.toBe(true);
    await expect(authorize(agent)).resolves.toBe(false);
    await expect(authorize(apiKey)).resolves.toBe(false);
    await expect(authorize(outOfScope)).resolves.toBe(false);
  });
});

it("filters payment and channel before pagination and includes legacy online orders", async () => {
  await order("filter-channel-a", "TC-FILTER-1", "processing", { salesChannel: "pos" });
  await order("filter-channel-b", "TC-FILTER-2", "processing", { paymentStatus: "unpaid" });
  await order("filter-channel-c", "TC-FILTER-3", "processing");
  await order("filter-channel-d", "TC-FILTER-4", "processing", { salesChannel: "online" });
  const query = { search: "TC-FILTER", paymentStatus: "paid", salesChannel: "online", limit: 1 };
  const first = await cmsOperation("tancommerceListAdminOrders", query, "test-staff=admin");
  expect(first.status).toBe(200);
  expect(await first.json()).toMatchObject({
    result: {
      items: [{ orderNumber: "TC-FILTER-3" }],
      nextCursor: "filter-channel-c",
    },
  });
  const second = await cmsOperation(
    "tancommerceListAdminOrders",
    {
      ...query,
      cursor: "filter-channel-c",
    },
    "test-staff=admin",
  );
  expect(await second.json()).toMatchObject({
    result: {
      items: [{ orderNumber: "TC-FILTER-4" }],
      nextCursor: null,
    },
  });
  const pos = await cmsOperation(
    "tancommerceListAdminOrders",
    {
      ...query,
      salesChannel: "pos",
    },
    "test-staff=admin",
  );
  expect(await pos.json()).toMatchObject({ result: { items: [{ orderNumber: "TC-FILTER-1" }] } });
});

it("applies date, currency, and inclusive total bounds before paging", async () => {
  await order("total-filter-a", "TC-TOTAL-1", "processing", { amount: 500, currency: "EUR" });
  await order("total-filter-b", "TC-TOTAL-2", "processing", { amount: 500 });
  await order("total-filter-c", "TC-TOTAL-3", "processing", { amount: 501, currency: "EUR" });
  await order("total-filter-d", "TC-TOTAL-4", "processing", {
    amount: 500,
    currency: "EUR",
    placedAt: "2026-03-09T12:00:00.000Z",
  });
  const result = await cmsOperation(
    "tancommerceListAdminOrders",
    {
      search: "TC-TOTAL",
      placedFrom: "2026-03-08",
      placedThrough: "2026-03-08",
      currency: "EUR",
      minTotal: "5",
      maxTotal: "5.00",
      limit: 1,
    },
    "test-staff=admin",
  );
  expect(result.status).toBe(200);
  expect(await result.json()).toMatchObject({
    result: { items: [{ orderNumber: "TC-TOTAL-1" }], nextCursor: null },
  });
});

it("preserves the original decimal text in order filter navigation", () => {
  const input = "?minTotal=1.25000000000000001&maxTotal=1.250&categoryIds=12&categoryIds=01";
  const result = parseStoreSearch(input);
  expect(result).toMatchObject({
    minTotal: "1.25000000000000001",
    maxTotal: "1.250",
    categoryIds: ["12", "01"],
  });
  const totals = { minTotal: result.minTotal, maxTotal: result.maxTotal, currency: "KWD" };
  expect(parseStoreSearch(stringifyStoreSearch(totals))).toEqual(totals);
});

it("searches checkout email for admin and editor while preserving order-number search and private summaries", async () => {
  await order("email-search-a", "TC-LOOKUP-1", "processing", "Matching.Email@example.test");
  await order("email-search-b", "TC-LOOKUP-2", "processing", "matching.email+second@example.test");
  await order("email-search-c", "TC-LOOKUP-3", "fulfilled", "matching.email+done@example.test");

  const filter = { search: "MATCHING.EMAIL", status: "processing", limit: 1 };
  const first = await cmsOperation("tancommerceListAdminOrders", filter, "test-staff=admin");
  expect(first.status).toBe(200);
  const body: unknown = await first.json();
  expect(body).toMatchObject({
    result: { items: [{ orderNumber: "TC-LOOKUP-1" }], nextCursor: "email-search-a" },
  });
  expect(JSON.stringify(body)).not.toContain("Matching.Email@example.test");

  const second = await cmsOperation(
    "tancommerceListAdminOrders",
    { ...filter, cursor: "email-search-a" },
    "test-staff=editor",
  );
  expect(await second.json()).toMatchObject({
    result: { items: [{ orderNumber: "TC-LOOKUP-2" }], nextCursor: null },
  });

  const viewer = await cmsOperation("tancommerceListAdminOrders", filter, "test-staff=viewer");
  expect(await viewer.json()).toMatchObject({ result: { items: [] } });

  const byNumber = await cmsOperation(
    "tancommerceListAdminOrders",
    { search: "TC-LOOKUP-3" },
    "test-staff=viewer",
  );
  expect(await byNumber.json()).toMatchObject({
    result: { items: [{ orderNumber: "TC-LOOKUP-3" }] },
  });
});
