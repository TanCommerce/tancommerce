// @vitest-environment jsdom
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { normalizeSession } from "@tanstack/cms-core";
import { CmsAuthProvider } from "@tanstack/cms-ui-react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import "./checkout-host-fixture.ts";

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  vi.restoreAllMocks();
});

vi.mock("@tanstack/react-router", async (importOriginal) => {
  // oxlint-disable-next-line typescript/consistent-type-imports
  const original = await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...original,
    Link: ({ children, to }: { children: React.ReactNode; to: string }) =>
      createElement("a", { href: to }, children),
  };
});

function renderRoute(component: React.ComponentType, session: ReturnType<typeof normalizeSession>) {
  const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory() });
  return renderToStaticMarkup(
    createElement(RouterContextProvider, {
      router,
      // oxlint-disable-next-line react/no-children-prop
      children: createElement(CmsAuthProvider, {
        initialSession: session,
        // oxlint-disable-next-line react/no-children-prop
        children: createElement(component),
      }),
    }),
  );
}

function renderInteractiveRoute(
  component: React.ComponentType,
  session: ReturnType<typeof normalizeSession>,
) {
  const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory() });
  render(
    createElement(RouterContextProvider, {
      router,
      // oxlint-disable-next-line react/no-children-prop
      children: createElement(CmsAuthProvider, {
        initialSession: session,
        // oxlint-disable-next-line react/no-children-prop
        children: createElement(component),
      }),
    }),
  );
  return router;
}

it("renders scoped order summaries and an authorized detail in the CMS admin shell", async () => {
  const { Route } = await import("../src/routes/admin.orders.tsx");
  const session = normalizeSession({
    id: "staff-1",
    name: "Store Admin",
    email: "staff@example.test",
    role: "admin",
    permissions: ["content.read", "content.publish"],
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useSearch").mockReturnValue({
    status: "processing",
    q: "TC-100",
    orderId: "order-100",
    reportStartDate: "2026-12-01",
    reportEndDate: "2026-12-31",
  });
  const loaded = {
    page: {
      items: [
        {
          orderId: "order-100",
          orderNumber: "TC-100",
          status: "processing",
          paymentStatus: "paid",
          fulfillmentStatus: "ready",
          amount: 4600,
          refundedAmount: 0,
          currency: "USD",
          itemCount: 1,
        },
      ],
      nextCursor: null,
    },
    detail: {
      orderId: "order-100",
      orderNumber: "TC-100",
      customerEmail: "buyer@example.test",
      status: "processing",
      paymentStatus: "paid",
      fulfillmentStatus: "ready",
      amount: 4600,
      refundedAmount: 0,
      currency: "USD",
      itemCount: 1,
      costTotal: 500,
      refundedCostTotal: 500,
      refundMethod: "stripe",
      shipmentPackages: [
        { id: "relay", amount: 800, carrier: "chowdeck-relay" },
        {
          id: "fez",
          amount: 700,
          booking: {
            packageId: "fez",
            carrier: "fez-delivery",
            shipment: { reference: "FEZ1", status: "Dispatched" },
          },
        },
      ],
      items: [
        {
          variantId: "mug-blue",
          quantity: 2,
          backorderedQuantity: 1,
          unitAmount: 2300,
          unitCostAmount: 500,
          refundedQuantity: 1,
          costAmount: 500,
          refundedCostAmount: 500,
        },
      ],
    },
    detailUnavailable: false,
    notes: {
      items: [
        {
          noteId: "a".repeat(64),
          orderId: "order-100",
          authorId: "staff-1",
          note: "<img src=x onerror=alert(1)>",
          createdAt: "2026-12-18T10:00:00.000Z",
        },
      ],
      nextCursor: `2026-12-18T09:00:00.000Z#${"c".repeat(64)}`,
    },
    notesUnavailable: false,
    customerNotes: {
      items: [
        {
          noteId: "d".repeat(64),
          orderId: "order-100",
          authorId: "staff-1",
          note: "Your parcel is ready for collection.",
          createdAt: "2026-12-18T11:00:00.000Z",
        },
      ],
      nextCursor: null,
    },
    customerNotesUnavailable: false,
    reportUnavailable: false,
    report: {
      startDate: "2026-12-01",
      endDate: "2026-12-31",
      timeZone: "UTC",
      orderCount: 2,
      byStatus: [
        { status: "pending", count: 0 },
        { status: "on-hold", count: 0 },
        { status: "processing", count: 0 },
        { status: "paid", count: 0 },
        { status: "fulfilled", count: 2 },
        { status: "cancelled", count: 0 },
        { status: "refunded", count: 0 },
        { status: "partially_refunded", count: 0 },
      ],
      byPaymentStatus: [
        { paymentStatus: "unpaid", count: 0 },
        { paymentStatus: "authorized", count: 0 },
        { paymentStatus: "paid", count: 2 },
        { paymentStatus: "no_payment_required", count: 0 },
        { paymentStatus: "failed", count: 0 },
        { paymentStatus: "refunded", count: 0 },
        { paymentStatus: "partially_refunded", count: 0 },
      ],
      orderMoneyByCurrency: [
        {
          currency: "USD",
          orderTotalAmount: 4600,
          recordedRefundAmount: 0,
          netAfterRecordedRefunds: 4600,
          stripeDisputeLostAmount: 1100,
          netAfterRefundsAndDisputes: 3500,
        },
      ],
      shippingSummary: {
        startDate: "2026-12-01",
        endDate: "2026-12-31",
        timeZone: "UTC",
        dateBasis: "order_placement",
        refundsDateBasis: "original_order_placement",
        ordersIncluded: 2,
        ordersMissingShippingSnapshot: 0,
        ordersMissingRefundAllocation: 0,
        complete: true,
        byCurrency: [
          {
            currency: "USD",
            shippingAmount: 1000,
            recordedShippingRefundAmount: 0,
            netShippingAmount: 1000,
          },
        ],
      },
    },
  } satisfies ReturnType<typeof Route.useLoaderData>;
  const load = vi.spyOn(Route, "useLoaderData").mockReturnValue(loaded);
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Admin orders route has no component");
  }

  const html = renderRoute(Screen, session);

  expect(html).toContain("Skip to content");
  expect(html).toContain("Authorized store orders");
  expect(html).toContain("TC-100");
  expect(html).toContain("Book shipment");
  expect(html).toContain("Refresh tracking");
  expect(html).toContain("Dispatched");
  expect(html).toContain("buyer@example.test");
  expect(html).toContain("mug-blue: 2 × $23.00");
  expect(html).toContain("Cost of goods after recorded item refunds $5.00");
  expect(html).toContain("Refunded cost $5.00");
  expect(html).toContain("Refunded item cost $5.00");
  expect(html).toContain("Cost $5.00");
  expect(html).toContain("1 on backorder");
  expect(html).toContain('aria-label="Filter orders"');
  expect(html).toContain('aria-label="Order status report"');
  expect(html).toContain("2 orders from 2026-12-01 through 2026-12-31 (UTC)");
  expect(html).toContain("fulfilled: 2");
  expect(html).toContain("Shipping charges (pre-tax)");
  expect(html).toContain(
    "USD: $10.00 shipping charges, $0.00 recorded shipping refunds, $10.00 net shipping charges",
  );
  expect(html).toContain(
    "USD: $46.00 order total, $0.00 recorded refunds, $11.00 lost Stripe disputes, $35.00 after refunds and dispute losses",
  );
  expect(html).toContain("Back to orders");
  expect(html).toContain("Mark order fulfilled");
  expect(html).toContain("Checking for a refund request that needs reconciliation.");
  expect(html).toContain(
    "Visible to authorized staff only. These notes are not sent to the customer.",
  );
  expect(html).toContain("notesCursor=2026-12-18T09%3A00%3A00.000Z%23");
  expect(html).toContain("Customer-visible notes");
  expect(html).toContain("Your parcel is ready for collection.");
  expect(html).toContain("Saving a note queues an email notification.");
  expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
  expect(html).not.toContain("<img src=x onerror=alert(1)>");
  expect(html).not.toContain("providerPaymentIdentity");
  expect(html.match(/<main\b/g)).toHaveLength(1);

  if (!loaded.detail) {
    throw new Error("The fixture order detail is missing.");
  }
  load.mockReturnValue({
    ...loaded,
    detail: { ...loaded.detail, fulfillmentBlockedByDispute: true },
    page: {
      ...loaded.page,
      items: loaded.page.items.map((item) => ({ ...item, fulfillmentBlockedByDispute: true })),
    },
  });
  const blocked = renderRoute(Screen, session);
  expect(blocked).toContain("A Stripe dispute loss leaves no collected balance for fulfillment.");
  expect(blocked).toContain("Refresh tracking");
  expect(blocked).not.toContain("Book shipment");
  expect(blocked).not.toContain("Mark order fulfilled");
});

it("adds an internal order note with a stable retry key and reports failures safely", async () => {
  const { Route } = await import("../src/routes/admin.orders.tsx");
  const session = normalizeSession({
    id: "staff-1",
    name: "Store Admin",
    email: "staff@example.test",
    role: "admin",
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useSearch").mockReturnValue({ orderId: "order-100" });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    page: { items: [], nextCursor: null },
    detail: {
      orderId: "order-100",
      orderNumber: "TC-100",
      status: "processing",
      paymentStatus: "paid",
      fulfillmentStatus: "ready",
      amount: 4600,
      currency: "USD",
      itemCount: 1,
      items: [{ variantId: "mug-blue", quantity: 2, unitAmount: 2300 }],
    },
    detailUnavailable: false,
    notes: { items: [], nextCursor: null },
    notesUnavailable: false,
  });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Admin orders route has no component");
  }

  const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(
      JSON.stringify({
        result: {
          status: "added",
          note: {
            noteId: "b".repeat(64),
            orderId: "order-100",
            authorId: "staff-1",
            note: "Call before dispatch.",
            createdAt: "2026-12-18T10:00:00.000Z",
          },
        },
      }),
      { status: 200 },
    ),
  );
  const router = renderInteractiveRoute(Screen, session);
  const invalidate = vi.spyOn(router, "invalidate").mockResolvedValue(undefined);
  fireEvent.change(screen.getByLabelText("Add an internal note"), {
    target: { value: "Call before dispatch." },
  });
  fireEvent.click(screen.getByRole("button", { name: "Add internal note" }));

  await waitFor(() =>
    expect(fetch).toHaveBeenCalledWith(
      "/api/cms/v1/ops/tancommerceAddAdminOrderNote",
      expect.objectContaining({ method: "POST" }),
    ),
  );
  const payload = z
    .object({ orderId: z.string(), requestId: z.string(), note: z.string() })
    .parse(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body)) as unknown);
  expect(payload).toMatchObject({ orderId: "order-100", note: "Call before dispatch." });
  expect(payload.requestId).toMatch(/^[0-9a-f-]{36}$/i);
  await waitFor(() => expect(screen.getByText("Internal note added.")).toBeDefined());
  expect(invalidate).toHaveBeenCalled();

  fetch.mockResolvedValue(
    new Response(JSON.stringify({ error: { message: "private storage detail" } }), { status: 403 }),
  );
  fireEvent.change(screen.getByLabelText("Add an internal note"), {
    target: { value: "A second internal note." },
  });
  fireEvent.click(screen.getByRole("button", { name: "Add internal note" }));
  await waitFor(() =>
    expect(
      screen.getByText("The internal note could not be saved. Verify the order and staff access."),
    ).toBeDefined(),
  );
  expect(
    screen.getByText("The internal note could not be saved. Verify the order and staff access.")
      .textContent,
  ).not.toContain("private storage detail");
});

it("queues a customer-visible order note and does not claim that email was delivered", async () => {
  const { Route } = await import("../src/routes/admin.orders.tsx");
  const session = normalizeSession({
    id: "staff-1",
    name: "Store Admin",
    email: "staff@example.test",
    role: "admin",
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useSearch").mockReturnValue({ orderId: "order-100" });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    page: { items: [], nextCursor: null },
    detail: {
      orderId: "order-100",
      orderNumber: "TC-100",
      status: "processing",
      paymentStatus: "paid",
      fulfillmentStatus: "ready",
      amount: 4600,
      currency: "USD",
      itemCount: 1,
      items: [{ variantId: "mug-blue", quantity: 2, unitAmount: 2300 }],
    },
    detailUnavailable: false,
    notes: { items: [], nextCursor: null },
    notesUnavailable: false,
    customerNotes: { items: [], nextCursor: null },
    customerNotesUnavailable: false,
    reportUnavailable: false,
    report: null,
  });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Admin orders route has no component");
  }
  const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(
      JSON.stringify({
        result: {
          status: "queued",
          note: {
            noteId: "e".repeat(64),
            orderId: "order-100",
            authorId: "staff-1",
            note: "Your parcel is ready for collection.",
            createdAt: "2026-12-18T11:00:00.000Z",
          },
        },
      }),
      { status: 200 },
    ),
  );
  const router = renderInteractiveRoute(Screen, session);
  const invalidate = vi.spyOn(router, "invalidate").mockResolvedValue(undefined);
  fireEvent.change(screen.getByLabelText("Add a customer-visible note"), {
    target: { value: "Your parcel is ready for collection." },
  });
  fireEvent.click(screen.getByRole("button", { name: "Add customer note" }));

  await waitFor(() =>
    expect(fetch).toHaveBeenCalledWith(
      "/api/cms/v1/ops/tancommerceAddAdminCustomerOrderNote",
      expect.objectContaining({ method: "POST" }),
    ),
  );
  const payload = z
    .object({ orderId: z.string(), requestId: z.string(), note: z.string() })
    .parse(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body)) as unknown);
  expect(payload).toMatchObject({
    orderId: "order-100",
    note: "Your parcel is ready for collection.",
  });
  expect(payload.requestId).toMatch(/^[0-9a-f-]{36}$/i);
  await waitFor(() =>
    expect(screen.getByText("Customer note saved. Notification queued.")).toBeDefined(),
  );
  expect(screen.queryByText(/email delivered|notification sent/i)).toBeNull();
  expect(invalidate).toHaveBeenCalled();
});

it("does not offer order completion to staff without publish permission", async () => {
  const { Route } = await import("../src/routes/admin.orders.tsx");
  const session = normalizeSession({
    id: "staff-reader",
    name: "Order Reader",
    email: "reader@example.test",
    isAdmin: false,
    role: "viewer",
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useSearch").mockReturnValue({ orderId: "order-100" });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    page: { items: [], nextCursor: null },
    detail: {
      orderId: "order-100",
      orderNumber: "TC-100",
      status: "processing",
      paymentStatus: "paid",
      fulfillmentStatus: "ready",
      amount: 4600,
      currency: "USD",
      itemCount: 1,
      items: [{ variantId: "mug-blue", quantity: 2, unitAmount: 2300 }],
    },
    detailUnavailable: false,
  });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Admin orders route has no component");
  }

  const html = renderRoute(Screen, session);

  expect(html).toContain("TC-100");
  expect(html).not.toContain("Mark order fulfilled");
  expect(html).not.toContain("Add customer note");
});

it("posts an eligible order fulfillment and reports server failures safely", async () => {
  const { Route } = await import("../src/routes/admin.orders.tsx");
  const session = normalizeSession({
    id: "staff-1",
    name: "Store Admin",
    email: "staff@example.test",
    role: "admin",
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useSearch").mockReturnValue({ orderId: "order-100" });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    page: { items: [], nextCursor: null },
    detail: {
      orderId: "order-100",
      orderNumber: "TC-100",
      status: "processing",
      paymentStatus: "paid",
      fulfillmentStatus: "ready",
      amount: 4600,
      currency: "USD",
      itemCount: 1,
      items: [{ variantId: "mug-blue", quantity: 2, unitAmount: 2300 }],
    },
    detailUnavailable: false,
  });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Admin orders route has no component");
  }
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(
      new Response(JSON.stringify({ result: { status: "fulfilled" } }), { status: 200 }),
    );
  const router = renderInteractiveRoute(Screen, session);
  const invalidate = vi.spyOn(router, "invalidate").mockResolvedValue(undefined);

  fireEvent.click(screen.getByRole("button", { name: "Mark order fulfilled" }));

  await waitFor(() =>
    expect(fetch).toHaveBeenCalledWith(
      "/api/cms/v1/ops/tancommerceMarkAdminOrderFulfilled",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ orderId: "order-100" }),
      }),
    ),
  );
  await waitFor(() => expect(screen.getByText("Order marked fulfilled.")).toBeDefined());
  expect(invalidate).toHaveBeenCalled();

  fetch.mockResolvedValue(
    new Response(JSON.stringify({ error: { message: "private storage detail" } }), { status: 403 }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Mark order fulfilled" }));
  await waitFor(() =>
    expect(
      screen.getByText(
        "The order could not be fulfilled. Verify payment, fulfillment, and staff access.",
      ),
    ).toBeDefined(),
  );
  expect(
    screen.getByText(
      "The order could not be fulfilled. Verify payment, fulfillment, and staff access.",
    ).textContent,
  ).not.toContain("private storage detail");
});

it("does not render order data for a staff session without content read permission", async () => {
  const { Route } = await import("../src/routes/admin.orders.tsx");
  const session = normalizeSession({
    isAuthenticated: true,
    isAdmin: false,
    user: { id: "viewer", role: "viewer" },
    role: "recovery",
    permissions: [],
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useSearch").mockReturnValue({});
  vi.spyOn(Route, "useLoaderData").mockReturnValue(null);
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Admin orders route has no component");
  }

  const html = renderRoute(Screen, session);

  expect(html).toContain("Order administration requires an authorized CMS staff session.");
  expect(html).not.toContain("Authorized store orders");
  expect(html).not.toContain("TC-100");
});

it("reconciles an uncertain Stripe refund using the same request ID and amount", async () => {
  const { Route } = await import("../src/routes/admin.orders.tsx");
  const session = normalizeSession({
    id: "staff-1",
    name: "Store Admin",
    email: "staff@example.test",
    role: "admin",
    permissions: ["content.read", "content.publish"],
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useSearch").mockReturnValue({ orderId: "stripe-order" });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    page: { items: [], nextCursor: null },
    detail: {
      orderId: "stripe-order",
      orderNumber: "TC-STRIPE",
      status: "processing",
      paymentStatus: "paid",
      fulfillmentStatus: "ready",
      amount: 4600,
      refundedAmount: 0,
      currency: "USD",
      itemCount: 1,
      refundMethod: "stripe",
      items: [{ variantId: "mug-blue", quantity: 2, unitAmount: 2300 }],
    },
    detailUnavailable: false,
  });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Admin orders route has no component");
  }
  const successful = {
    status: "recorded",
    duplicate: true,
    amount: 1200,
    currency: "USD",
    refundedAmount: 1200,
    remainingAmount: 3400,
    paymentStatus: "partially_refunded",
    providerStatus: "succeeded",
  };
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          result: {
            status: "unknown",
            duplicate: false,
            amount: 1200,
            currency: "USD",
            refundedAmount: 0,
            remainingAmount: 3400,
            paymentStatus: "paid",
          },
        }),
        { status: 200 },
      ),
    )
    .mockResolvedValueOnce(new Response(JSON.stringify({ result: successful }), { status: 200 }));
  const router = renderInteractiveRoute(Screen, session);
  vi.spyOn(router, "invalidate").mockResolvedValue(undefined);

  fireEvent.change(screen.getByLabelText("Refund amount in minor units (USD)"), {
    target: { value: "1200" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Request Stripe refund" }));
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  await screen.findByText(
    "Stripe reports unknown. The amount remains reserved. Retry this same request to reconcile it.",
  );
  expect(screen.getByLabelText("Refund amount in minor units (USD)")).toHaveProperty(
    "disabled",
    true,
  );
  const savedRequest = window.sessionStorage.getItem(
    "tancommerce:admin-order-refund:staff-1:stripe-order",
  );
  expect(savedRequest).not.toBeNull();
  cleanup();
  const recoveredRouter = renderInteractiveRoute(Screen, session);
  vi.spyOn(recoveredRouter, "invalidate").mockResolvedValue(undefined);
  await screen.findByRole("button", { name: "Reconcile same Stripe request" });
  fireEvent.click(screen.getByRole("button", { name: "Reconcile same Stripe request" }));

  await screen.findByText(/Stripe confirmed the refund: \$12\.00/);
  expect(fetch).toHaveBeenCalledTimes(2);
  const refundRequest = z.object({ orderId: z.string(), requestId: z.uuid(), amount: z.int() });
  const firstBody = refundRequest.parse(
    JSON.parse(String(fetch.mock.calls[0]?.[1]?.body)) as unknown,
  );
  const secondBody = refundRequest.parse(
    JSON.parse(String(fetch.mock.calls[1]?.[1]?.body)) as unknown,
  );
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    "/api/cms/v1/ops/tancommerceRequestStripeOrderRefund",
    "/api/cms/v1/ops/tancommerceRequestStripeOrderRefund",
  ]);
  expect(firstBody).toMatchObject({ orderId: "stripe-order", amount: 1200 });
  expect(secondBody).toEqual(firstBody);
  expect(JSON.stringify(firstBody)).not.toContain("paymentIntent");
  expect(JSON.stringify(firstBody)).not.toContain("acct_");
});

it("records an already completed offline refund with its external reference", async () => {
  const { Route } = await import("../src/routes/admin.orders.tsx");
  const session = normalizeSession({
    id: "staff-1",
    name: "Store Admin",
    email: "staff@example.test",
    role: "admin",
    permissions: ["content.read", "content.publish"],
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useSearch").mockReturnValue({ orderId: "offline-order" });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    page: { items: [], nextCursor: null },
    detail: {
      orderId: "offline-order",
      orderNumber: "TC-OFFLINE",
      status: "processing",
      paymentStatus: "paid",
      fulfillmentStatus: "ready",
      amount: 4600,
      refundedAmount: 0,
      currency: "USD",
      itemCount: 1,
      refundMethod: "manual_offline",
      items: [{ variantId: "mug-blue", quantity: 2, unitAmount: 2300 }],
    },
    detailUnavailable: false,
  });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Admin orders route has no component");
  }
  const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(
      JSON.stringify({
        result: {
          status: "recorded",
          duplicate: false,
          amount: 1200,
          currency: "USD",
          refundedAmount: 1200,
          remainingAmount: 3400,
          paymentStatus: "partially_refunded",
        },
      }),
      { status: 200 },
    ),
  );
  const router = renderInteractiveRoute(Screen, session);
  vi.spyOn(router, "invalidate").mockResolvedValue(undefined);

  fireEvent.change(screen.getByLabelText("Refund amount in minor units (USD)"), {
    target: { value: "1200" },
  });
  fireEvent.change(screen.getByLabelText("External refund reference"), {
    target: { value: "bank-return-42" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Record completed offline refund" }));

  await screen.findByText(/External refund recorded: \$12\.00/);
  const payload = z
    .object({
      orderId: z.string(),
      requestId: z.uuid(),
      amount: z.int(),
      externalReference: z.string(),
    })
    .parse(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body)) as unknown);
  expect(fetch).toHaveBeenCalledWith(
    "/api/cms/v1/ops/tancommerceRecordManualOrderRefund",
    expect.objectContaining({ method: "POST" }),
  );
  expect(payload).toMatchObject({
    orderId: "offline-order",
    amount: 1200,
    externalReference: "bank-return-42",
  });
  expect(screen.getByText(/does not move money/)).toBeDefined();
});

it("submits the selected saved order components and tax-aware total", async () => {
  const { Route } = await import("../src/routes/admin.orders.tsx");
  const session = normalizeSession({
    id: "staff-1",
    name: "Store Admin",
    email: "staff@example.test",
    role: "admin",
    permissions: ["content.read", "content.publish"],
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useSearch").mockReturnValue({ orderId: "offline-itemized-order" });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    page: { items: [], nextCursor: null },
    detail: {
      orderId: "offline-itemized-order",
      orderNumber: "TC-ITEMIZED",
      status: "processing",
      paymentStatus: "paid",
      fulfillmentStatus: "ready",
      amount: 4600,
      refundedAmount: 0,
      currency: "USD",
      itemCount: 1,
      refundMethod: "manual_offline",
      items: [{ variantId: "mug-blue", quantity: 2, unitAmount: 2300 }],
      refundComponents: {
        required: false,
        items: [
          {
            variantId: "mug-blue",
            quantity: 2,
            amount: 4600,
            taxAmount: 0,
            sourceQuantity: 2,
            sourceAmount: 4600,
            closeRoundingResidue: true,
          },
        ],
        fees: [],
      },
    },
    detailUnavailable: false,
  });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Admin orders route has no component");
  }
  const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(
      JSON.stringify({
        result: {
          status: "recorded",
          duplicate: false,
          amount: 4600,
          currency: "USD",
          refundedAmount: 4600,
          remainingAmount: 0,
          paymentStatus: "refunded",
          restockStatus: "completed",
          restocked: true,
        },
      }),
      { status: 200 },
    ),
  );
  const router = renderInteractiveRoute(Screen, session);
  vi.spyOn(router, "invalidate").mockResolvedValue(undefined);

  fireEvent.click(
    screen.getByLabelText("Refund selected order components with their saved tax breakdown"),
  );
  fireEvent.click(screen.getByLabelText(/Item mug-blue, 2 remaining unit/));
  const quantityInput = screen.getByLabelText("Quantity to refund for Item mug-blue");
  fireEvent.change(quantityInput, { target: { value: "" } });
  expect(quantityInput).toHaveProperty("value", "");
  fireEvent.change(screen.getByLabelText("External refund reference"), {
    target: { value: "bank-return-itemized" },
  });
  const quantityAlert = await screen.findByText(
    "Enter a whole quantity within the remaining item quantity.",
  );
  expect(quantityAlert.getAttribute("role")).toBe("alert");
  expect(screen.getByRole("button", { name: "Record completed offline refund" })).toHaveProperty(
    "disabled",
    true,
  );
  expect(fetch).not.toHaveBeenCalled();
  fireEvent.change(quantityInput, {
    target: { value: "1" },
  });
  expect(screen.getByRole("button", { name: "Record completed offline refund" })).toHaveProperty(
    "disabled",
    false,
  );
  fireEvent.click(
    screen.getByLabelText(
      "Restore inventory for selected items whose stock was reduced at checkout",
    ),
  );
  expect(screen.getByLabelText("Refund amount in minor units (USD)")).toHaveProperty(
    "value",
    "2300",
  );
  fireEvent.click(screen.getByRole("button", { name: "Record completed offline refund" }));

  await screen.findByText(/External refund recorded: \$46\.00/);
  const payload = z
    .object({
      orderId: z.string(),
      requestId: z.uuid(),
      amount: z.int(),
      externalReference: z.string(),
      restock: z.boolean(),
      components: z.object({
        items: z.array(z.object({ variantId: z.string(), quantity: z.int().positive() })),
        shipping: z.boolean(),
        fees: z.array(z.string()),
      }),
    })
    .parse(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body)) as unknown);
  expect(payload).toMatchObject({
    orderId: "offline-itemized-order",
    amount: 2300,
    restock: true,
    components: { items: [{ variantId: "mug-blue", quantity: 1 }], shipping: false, fees: [] },
  });
});

it("does not send a Stripe refund when session storage cannot keep its retry key", async () => {
  const { Route } = await import("../src/routes/admin.orders.tsx");
  const session = normalizeSession({
    id: "staff-storage",
    name: "Store Admin",
    email: "staff@example.test",
    role: "admin",
    permissions: ["content.read", "content.publish"],
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useSearch").mockReturnValue({ orderId: "stripe-storage-order" });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    page: { items: [], nextCursor: null },
    detail: {
      orderId: "stripe-storage-order",
      orderNumber: "TC-STRIPE-STORAGE",
      status: "processing",
      paymentStatus: "paid",
      fulfillmentStatus: "ready",
      amount: 4600,
      refundedAmount: 0,
      currency: "USD",
      itemCount: 1,
      refundMethod: "stripe",
      items: [{ variantId: "mug-blue", quantity: 2, unitAmount: 2300 }],
    },
    detailUnavailable: false,
  });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Admin orders route has no component");
  }
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(new Response(JSON.stringify({ result: {} }), { status: 200 }));
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("session storage unavailable");
  });
  renderInteractiveRoute(Screen, session);

  fireEvent.change(screen.getByLabelText("Refund amount in minor units (USD)"), {
    target: { value: "1200" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Request Stripe refund" }));

  await screen.findByText("This browser cannot save a safe retry key. No refund request was sent.");
  expect(fetch).not.toHaveBeenCalled();
});

it("lets staff correct an offline refund after a definitive conflict", async () => {
  const { Route } = await import("../src/routes/admin.orders.tsx");
  const session = normalizeSession({
    id: "staff-conflict",
    name: "Store Admin",
    email: "staff@example.test",
    role: "admin",
    permissions: ["content.read", "content.publish"],
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useSearch").mockReturnValue({ orderId: "offline-conflict-order" });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    page: { items: [], nextCursor: null },
    detail: {
      orderId: "offline-conflict-order",
      orderNumber: "TC-OFFLINE-CONFLICT",
      status: "processing",
      paymentStatus: "paid",
      fulfillmentStatus: "ready",
      amount: 4600,
      refundedAmount: 0,
      currency: "USD",
      itemCount: 1,
      refundMethod: "manual_offline",
      items: [{ variantId: "mug-blue", quantity: 2, unitAmount: 2300 }],
    },
    detailUnavailable: false,
  });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Admin orders route has no component");
  }
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { message: "Refund conflicts with order state." } }), {
        status: 409,
      }),
    )
    .mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          result: {
            status: "recorded",
            duplicate: false,
            amount: 1400,
            currency: "USD",
            refundedAmount: 1400,
            remainingAmount: 3200,
            paymentStatus: "partially_refunded",
          },
        }),
        { status: 200 },
      ),
    );
  const router = renderInteractiveRoute(Screen, session);
  vi.spyOn(router, "invalidate").mockResolvedValue(undefined);

  fireEvent.change(screen.getByLabelText("Refund amount in minor units (USD)"), {
    target: { value: "1200" },
  });
  fireEvent.change(screen.getByLabelText("External refund reference"), {
    target: { value: "bank-return-42" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Record completed offline refund" }));
  await screen.findByText(
    "The refund was rejected. Check order eligibility and your CMS staff access.",
  );

  fireEvent.change(screen.getByLabelText("Refund amount in minor units (USD)"), {
    target: { value: "1400" },
  });
  fireEvent.change(screen.getByLabelText("External refund reference"), {
    target: { value: "bank-return-43" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Record completed offline refund" }));
  await screen.findByText(/External refund recorded: \$14\.00/);
  const requestIds = fetch.mock.calls.map(
    (call) =>
      z.object({ requestId: z.uuid() }).parse(JSON.parse(String(call[1]?.body)) as unknown)
        .requestId,
  );
  expect(requestIds).toHaveLength(2);
  expect(requestIds[0]).not.toBe(requestIds[1]);
});

it("selects eligible orders and reports individual bulk fulfillment outcomes", async () => {
  const { Route } = await import("../src/routes/admin.orders.tsx");
  const session = normalizeSession({
    id: "staff-bulk",
    name: "Store Admin",
    email: "staff@example.test",
    role: "admin",
    permissions: ["content.read", "content.publish"],
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useSearch").mockReturnValue({});
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    page: {
      items: [
        {
          orderId: "bulk-1",
          orderNumber: "TC-1",
          status: "processing",
          paymentStatus: "paid",
          fulfillmentStatus: "ready",
          amount: 100,
          refundedAmount: 0,
          currency: "USD",
          itemCount: 1,
        },
        {
          orderId: "bulk-2",
          orderNumber: "TC-2",
          status: "paid",
          paymentStatus: "paid",
          fulfillmentStatus: "ready",
          amount: 100,
          refundedAmount: 0,
          currency: "USD",
          itemCount: 1,
        },
        {
          orderId: "bulk-3",
          orderNumber: "TC-3",
          status: "pending",
          paymentStatus: "unpaid",
          fulfillmentStatus: "ready",
          amount: 100,
          refundedAmount: 0,
          currency: "USD",
          itemCount: 1,
        },
      ],
      nextCursor: null,
    },
    detail: null,
    report: null,
    reportUnavailable: false,
    withdrawalEnabled: false,
  });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Admin orders route has no component");
  }
  const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(
      JSON.stringify({
        result: {
          results: [
            { orderId: "bulk-1", status: "fulfilled" },
            { orderId: "bulk-2", status: "unconfirmed" },
          ],
        },
      }),
      { status: 200 },
    ),
  );
  const router = renderInteractiveRoute(Screen, session);
  const invalidate = vi.spyOn(router, "invalidate").mockResolvedValue(undefined);
  expect(screen.queryByRole("checkbox", { name: "Select order TC-3" })).toBeNull();
  fireEvent.click(screen.getByRole("checkbox", { name: "Select order TC-1" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Select order TC-2" }));
  fireEvent.click(screen.getByRole("button", { name: "Fulfill selected orders" }));
  await waitFor(() =>
    expect(screen.getByRole("status").textContent).toContain("TC-2: unconfirmed"),
  );
  expect(fetch).toHaveBeenCalledWith(
    "/api/cms/v1/ops/tancommerceBulkFulfillAdminOrders",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ orderIds: ["bulk-1", "bulk-2"] }),
    }),
  );
  expect(invalidate).toHaveBeenCalled();
});

it("submits partial shipping and fee amounts without accepting client tax", async () => {
  const { Route } = await import("../src/routes/admin.orders.tsx");
  const session = normalizeSession({
    id: "staff-components",
    name: "Store Admin",
    email: "staff@example.test",
    role: "admin",
    permissions: ["content.read", "content.publish"],
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  vi.spyOn(Route, "useSearch").mockReturnValue({ orderId: "partial-components" });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    page: { items: [], nextCursor: null },
    detail: {
      orderId: "partial-components",
      orderNumber: "TC-PARTIAL",
      status: "processing",
      paymentStatus: "paid",
      fulfillmentStatus: "ready",
      amount: 437,
      refundedAmount: 0,
      currency: "USD",
      itemCount: 0,
      refundMethod: "manual_offline",
      items: [],
      refundComponents: {
        required: false,
        items: [],
        shipping: { amount: 327, taxAmount: 27 },
        fees: [{ id: "service", name: "Service fee", amount: 110, taxAmount: 10 }],
      },
    },
    detailUnavailable: false,
  });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Admin orders route has no component");
  }
  const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(
      JSON.stringify({
        result: {
          status: "recorded",
          duplicate: false,
          amount: 164,
          currency: "USD",
          refundedAmount: 164,
          remainingAmount: 273,
          paymentStatus: "partially_refunded",
        },
      }),
      { status: 200 },
    ),
  );
  const router = renderInteractiveRoute(Screen, session);
  vi.spyOn(router, "invalidate").mockResolvedValue(undefined);
  fireEvent.click(
    screen.getByLabelText("Refund selected order components with their saved tax breakdown"),
  );
  fireEvent.click(screen.getByLabelText(/Shipping,/));
  fireEvent.click(screen.getByLabelText(/Service fee,/));
  const shipping = screen.getByLabelText("Shipping refund in minor units");
  fireEvent.change(shipping, { target: { value: "" } });
  expect(shipping).toHaveProperty("value", "");
  expect(screen.getByRole("button", { name: "Record completed offline refund" })).toHaveProperty(
    "disabled",
    true,
  );
  fireEvent.change(shipping, { target: { value: "109" } });
  fireEvent.change(screen.getByLabelText("Service fee refund in minor units"), {
    target: { value: "55" },
  });
  fireEvent.change(screen.getByLabelText("External refund reference"), {
    target: { value: "bank-partial" },
  });
  expect(screen.getByLabelText("Refund amount in minor units (USD)")).toHaveProperty(
    "value",
    "164",
  );
  fireEvent.click(screen.getByRole("button", { name: "Record completed offline refund" }));
  await screen.findByText(/External refund recorded/);
  const payload = JSON.parse(String(fetch.mock.calls[0]?.[1]?.body)) as unknown;
  expect(payload).toMatchObject({
    amount: 164,
    components: {
      items: [],
      shipping: true,
      shippingAmount: 109,
      fees: ["service"],
      feeAmounts: [{ id: "service", amount: 55 }],
    },
  });
});
