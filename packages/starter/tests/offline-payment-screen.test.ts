// @vitest-environment jsdom
import { createElement } from "react";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { normalizeSession } from "@tanstack/cms-core";
import { commitDocument } from "@tanstack/cms-core/server";
import { CmsAuthProvider } from "@tanstack/cms-ui-react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentType } from "react";
import { z } from "zod";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import { afterEach, expect, it, vi } from "vite-plus/test";
import {
  cmsOperation,
  confirmCart,
  createCart,
  providerInitialize,
  setCheckoutAdjustmentsResolver,
} from "./checkout-host-fixture.ts";

vi.mock("@tanstack/react-router", async (importOriginal) => {
  // oxlint-disable-next-line typescript/consistent-type-imports
  const original = await importOriginal<typeof import("@tanstack/react-router")>();
  return { ...original, useRouter: () => ({ invalidate: () => Promise.resolve() }) };
});

vi.mock("../src/storefront-navigation.ts", () => ({ navigateTo: vi.fn() }));
import { navigateTo } from "../src/storefront-navigation.ts";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function response(result: unknown) {
  return { ok: true, json: async () => ({ result }) };
}

async function renderRouteComponent(
  component: ComponentType,
  session?: ReturnType<typeof normalizeSession>,
) {
  const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory() });
  const screenContent = session
    ? createElement(CmsAuthProvider, {
        initialSession: session,
        // oxlint-disable-next-line react/no-children-prop
        children: createElement(component),
      })
    : createElement(component);
  return render(
    createElement(RouterContextProvider, {
      router,
      // oxlint-disable-next-line react/no-children-prop
      children: screenContent,
    }),
  );
}

it("lets authorized staff configure offline methods with labels, keyboard focus, and CMS theme tokens", async () => {
  const { Route } = await import("../src/routes/admin.offline-payments.tsx");
  const session = normalizeSession({
    id: "admin",
    name: "Store Admin",
    email: "admin@example.test",
    role: "admin",
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(
      response({
        method: "bank_transfer",
        settings: {
          enabled: false,
          title: "Direct bank transfer",
          description: "",
          instructions: "",
          allowedShippingMethodIds: [],
          bankAccounts: [],
          revision: 0,
        },
      }),
    )
    .mockResolvedValueOnce(
      response({
        method: "bank_transfer",
        settings: {
          enabled: true,
          title: "Transfer to our store",
          description: "Use the order number as your reference.",
          instructions: "Pay the exact amount shown.",
          allowedShippingMethodIds: [],
          bankAccounts: [{ accountName: "Store", accountNumber: "12345", bankName: "Test Bank" }],
          revision: 1,
        },
      }),
    );
  vi.stubGlobal("fetch", fetchMock);
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Offline payment administration route has no component");
  }
  await renderRouteComponent(Screen, session);

  const title = await screen.findByLabelText("Customer-facing title");
  title.focus();
  expect(document.activeElement).toBe(title);
  fireEvent.change(title, { target: { value: "Transfer to our store" } });
  fireEvent.click(screen.getByLabelText("Enable this method"));
  fireEvent.click(screen.getByRole("button", { name: "Add bank account" }));
  fireEvent.change(screen.getByLabelText("Account name"), {
    target: { value: "Store" },
  });
  fireEvent.change(screen.getByLabelText("Account number"), {
    target: { value: "12345" },
  });
  fireEvent.change(screen.getByLabelText("Bank name"), { target: { value: "Test Bank" } });
  fireEvent.click(screen.getByRole("button", { name: "Save payment settings" }));
  await waitFor(() => expect(screen.getByRole("status").textContent).toContain("settings saved"));
  const saveCall = fetchMock.mock.calls[1];
  expect(JSON.parse(String(saveCall?.[1]?.body))).toMatchObject({
    method: "bank_transfer",
    settings: {
      enabled: true,
      expectedRevision: 0,
      title: "Transfer to our store",
      bankAccounts: [{ accountName: "Store", accountNumber: "12345", bankName: "Test Bank" }],
    },
  });
  fetchMock.mockResolvedValueOnce({
    ok: false,
    json: async () => ({ error: { message: "Payment settings are invalid." } }),
  });
  fireEvent.click(screen.getByRole("button", { name: "Save payment settings" }));
  expect(await screen.findByRole("status")).toHaveProperty(
    "textContent",
    "Payment settings are invalid.",
  );
  const packageCssPath = resolve(process.cwd(), "src/admin-commerce.css");
  const workspaceCssPath = resolve(process.cwd(), "packages/starter/src/admin-commerce.css");
  const css = await readFile(
    existsSync(packageCssPath) ? packageCssPath : workspaceCssPath,
    "utf8",
  );
  expect(css).toContain("var(--cms-admin-surface)");
  expect(css).toContain("var(--cms-admin-fg)");
  expect(css).toContain("var(--cms-admin-ring)");
});

it("hides private payment controls from a staff session without content-write permission", async () => {
  const { Route } = await import("../src/routes/admin.offline-payments.tsx");
  const session = normalizeSession({
    id: "recovery",
    name: "Recovery Staff",
    email: "recovery@example.test",
    role: "recovery",
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  const fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Offline payment administration route has no component");
  }
  await renderRouteComponent(Screen, session);

  expect(
    screen.getByText("Offline payment settings require CMS content-write permission."),
  ).toBeTruthy();
  expect(screen.queryByLabelText("Customer-facing title")).toBeNull();
  expect(screen.queryByLabelText("Known order ID")).toBeNull();
  expect(fetchMock).not.toHaveBeenCalled();
});

it("shows cheque and COD settings only on their matching methods", async () => {
  const { Route } = await import("../src/routes/admin.offline-payments.tsx");
  const session = normalizeSession({
    id: "admin",
    name: "Store Admin",
    email: "admin@example.test",
    role: "admin",
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    const { method } = z
      .object({ method: z.enum(["bank_transfer", "cheque", "cod"]) })
      .parse(JSON.parse(url.searchParams.get("input") ?? "{}"));
    return response({
      method,
      settings: {
        enabled: false,
        title:
          method === "bank_transfer"
            ? "Direct bank transfer"
            : method === "cheque"
              ? "Cheque"
              : "Cash on delivery",
        description: "",
        instructions: "",
        allowedShippingMethodIds: [],
        ...(method === "bank_transfer" ? { bankAccounts: [] } : null),
        ...(method === "cod" ? { allowVirtualOrders: false } : null),
        revision: 0,
      },
    });
  });
  vi.stubGlobal("fetch", fetchMock);
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Offline payment administration route has no component");
  }
  await renderRouteComponent(Screen, session);

  const methodSelect = screen.getByLabelText("Payment method");
  fireEvent.change(methodSelect, { target: { value: "cheque" } });
  await waitFor(() =>
    expect(screen.getByLabelText("Customer-facing title")).toHaveProperty("value", "Cheque"),
  );
  expect(
    screen.queryByRole("group", { name: "Bank accounts shown to the order owner" }),
  ).toBeNull();
  expect(screen.queryByLabelText("Allow virtual orders")).toBeNull();

  fireEvent.change(methodSelect, { target: { value: "cod" } });
  expect(await screen.findByLabelText("Allow virtual orders")).toBeTruthy();
  expect(
    screen.queryByRole("group", { name: "Bank accounts shown to the order owner" }),
  ).toBeNull();
});

it("loads a known order and records only an explicit full-amount observation", async () => {
  const { Route } = await import("../src/routes/admin.offline-payments.tsx");
  const session = normalizeSession({
    id: "admin",
    name: "Store Admin",
    email: "admin@example.test",
    role: "admin",
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  const pendingOrder = {
    orderId: "checkout-order-one",
    status: "on-hold",
    paymentStatus: "unpaid",
    amount: 2300,
    currency: "USD",
    offlinePayment: {
      method: "bank_transfer",
      title: "Direct bank transfer",
      description: "Transfer the full amount.",
      instructions: "Use the order ID as your reference.",
      bankAccounts: [{ accountName: "Store", accountNumber: "12345", bankName: "Test Bank" }],
      dueAmount: 2300,
      currency: "USD",
    },
    receipt: null,
  };
  const paidOrder = {
    ...pendingOrder,
    status: "processing",
    paymentStatus: "paid",
    receipt: {
      outcome: "cleared",
      amount: 2300,
      currency: "USD",
      recordedAt: "2026-12-18T00:00:00.000Z",
      actorId: "admin",
    },
  };
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(
      response({
        method: "bank_transfer",
        settings: {
          enabled: false,
          title: "Direct bank transfer",
          description: "",
          instructions: "",
          allowedShippingMethodIds: [],
          bankAccounts: [],
          revision: 0,
        },
      }),
    )
    .mockResolvedValueOnce(response(pendingOrder))
    .mockResolvedValueOnce(response({ orderId: pendingOrder.orderId, status: "paid" }))
    .mockResolvedValueOnce(response(paidOrder));
  vi.stubGlobal("fetch", fetchMock);
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Offline payment administration route has no component");
  }
  await renderRouteComponent(Screen, session);

  fireEvent.change(screen.getByLabelText("Known order ID"), {
    target: { value: pendingOrder.orderId },
  });
  fireEvent.click(await screen.findByRole("button", { name: "Look up order" }));
  expect(await screen.findByText("Use the order ID as your reference.")).toBeTruthy();
  expect(screen.getByText("12345")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Full amount observed in minor units"), {
    target: { value: "2300" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Record cleared receipt" }));
  await waitFor(() => expect(screen.getByRole("status").textContent).toContain("order is paid"));
  expect(JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body))).toMatchObject({
    orderId: pendingOrder.orderId,
    amount: 2300,
    currency: "USD",
  });
  expect(JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body)).requestId).toMatch(
    /^[0-9a-f-]{36}$/i,
  );
  expect(providerInitialize).not.toHaveBeenCalled();
});

it("offers online and offline choices, then creates only the selected offline order", async () => {
  const { Route } = await import("../src/routes/checkout.tsx");
  const review = {
    version: "f".repeat(64),
    currency: "USD",
    subtotal: 2300,
    payableAmount: 2300,
    items: [
      {
        variantId: "sand",
        quantity: 1,
        unitAmount: 2300,
        lineSubtotal: 2300,
        title: "Stoneware Mug",
        image: null,
      },
    ],
    adjustments: { shipping: 0, discount: 0, tax: 0 },
    priceChanges: [],
  };
  vi.spyOn(Route, "useLoaderData").mockReturnValue(review);
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("tancommerceGetCart")) {
      return response({ items: [], currency: "USD" });
    }
    if (url.includes("tancommerceConfirmCheckout")) {
      return response({ id: "checkout-test-one", status: "reserved" });
    }
    if (url.includes("tancommerceListOfflinePaymentMethods")) {
      return response([
        { method: "bank_transfer", title: "Bank transfer", description: "Pay by bank." },
      ]);
    }
    if (url.includes("tancommerceListPaymentProviders")) {
      return response([
        {
          id: "fixture-provider",
          label: "Fixture payment",
          currency: "USD",
          style: "hosted",
          paymentMethods: [],
          features: [],
          marketplace: null,
        },
      ]);
    }
    if (url.includes("tancommerceCreateOfflineOrder")) {
      return response({
        orderId: "checkout-test-one",
        checkoutId: "checkout-test-one",
        method: "bank_transfer",
        status: "unpaid",
        amount: 2300,
        currency: "USD",
      });
    }
    throw new Error(`Unexpected checkout request: ${url} ${init?.method ?? "GET"}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Checkout route has no component");
  }
  await renderRouteComponent(Screen);

  fireEvent.change(screen.getByLabelText("Email address"), {
    target: { value: "shopper@example.test" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Continue to secure payment" }));
  expect(await screen.findByRole("option", { name: "Bank transfer" })).toBeTruthy();
  expect(screen.getByRole("option", { name: "Fixture payment" })).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Payment method"), {
    target: { value: "offline:bank_transfer" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Continue with selected method" }));
  await waitFor(() =>
    expect(navigateTo).toHaveBeenCalledWith("/checkout/result?checkoutId=checkout-test-one"),
  );
  const calls = fetchMock.mock.calls.map(([url, init]) => ({
    url: String(url),
    body: init?.body ? JSON.parse(String(init.body)) : null,
  }));
  expect(calls.find(({ url }) => url.endsWith("tancommerceCreateOfflineOrder"))?.body).toEqual({
    checkoutId: "checkout-test-one",
    method: "bank_transfer",
  });
  expect(calls.some(({ url }) => /tancommerceStart(Provider)?Checkout/.test(url))).toBe(false);
  expect(providerInitialize).not.toHaveBeenCalled();
});

it("shows owner-scoped order instructions without online cancellation or polling", async () => {
  vi.useFakeTimers();
  const { Route } = await import("../src/routes/checkout.result.tsx");
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    kind: "offline",
    orderId: "checkout-order-one",
    status: "on-hold",
    paymentStatus: "unpaid",
    amount: 2300,
    currency: "USD",
    offlinePayment: {
      method: "bank_transfer",
      title: "Direct bank transfer",
      description: "Transfer the exact amount.",
      instructions: "Use the order number as your reference.",
      bankAccounts: [{ accountName: "Store", accountNumber: "12345", bankName: "Test Bank" }],
      dueAmount: 2300,
      currency: "USD",
    },
    receipt: null,
  });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Checkout result route has no component");
  }
  await renderRouteComponent(Screen);

  expect(screen.getByText("Use the order number as your reference.")).toBeTruthy();
  expect(screen.getByText("Payment is due. Follow the instructions below.")).toBeTruthy();
  expect(screen.getByText("Amount due")).toBeTruthy();
  expect(screen.getByText("12345")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Cancel unpaid checkout" })).toBeNull();
  expect(screen.getByRole("button", { name: "Refresh order status" })).toBeTruthy();
});

it("does not show a refunded offline order as still due", async () => {
  const { Route } = await import("../src/routes/checkout.result.tsx");
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    kind: "offline",
    orderId: "checkout-order-refunded",
    status: "refunded",
    paymentStatus: "refunded",
    amount: 2300,
    currency: "USD",
    offlinePayment: {
      method: "cheque",
      title: "Cheque",
      description: "Present the cheque to the store.",
      instructions: "Make the cheque payable to the store.",
      dueAmount: 2300,
      currency: "USD",
    },
    receipt: null,
  });
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Checkout result route has no component");
  }
  await renderRouteComponent(Screen);

  expect(
    screen.getByText("This order is marked refunded. Contact the store for refund details."),
  ).toBeTruthy();
  expect(screen.getByText("Order amount")).toBeTruthy();
  expect(screen.queryByText("Payment is due. Follow the instructions below.")).toBeNull();
  expect(screen.queryByText("Amount due")).toBeNull();
});

it("clears a failed online checkout bookmark when returning to checkout", async () => {
  const { Route } = await import("../src/routes/checkout.result.tsx");
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    kind: "online",
    checkoutId: "checkout-online-failed",
    paymentStatus: "failed",
    fulfillmentStatus: null,
    orderId: null,
  });
  window.sessionStorage.setItem(
    "tancommerce-checkout",
    JSON.stringify({
      version: "f".repeat(64),
      requestId: crypto.randomUUID(),
      checkoutId: "checkout-online-failed",
    }),
  );
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Checkout result route has no component");
  }
  await renderRouteComponent(Screen);
  const backLink = screen.getByRole("link", { name: "Back to checkout" });
  backLink.addEventListener("click", (event) => event.preventDefault(), { once: true });
  fireEvent.click(backLink);

  expect(window.sessionStorage.getItem("tancommerce-checkout")).toBeNull();
});

it.each([
  {
    method: "bank_transfer",
    title: "Direct bank transfer",
    outcome: "cleared",
    receiptOperation: "tancommerceRecordOfflineReceipt",
  },
  {
    method: "cheque",
    title: "Cheque",
    outcome: "cleared",
    receiptOperation: "tancommerceRecordOfflineReceipt",
  },
  {
    method: "cod",
    title: "Cash on delivery",
    outcome: "collected",
    receiptOperation: "tancommerceRecordCodCollection",
  },
] as const)(
  "verifies $method checkout and staff settlement through the representative CMS host",
  async ({ method, title, outcome, receiptOperation }) => {
    const settings = await cmsOperation(
      "tancommerceSaveOfflinePaymentSettings",
      {
        method,
        settings: {
          enabled: true,
          title,
          description: "Transfer the full amount.",
          instructions: "Use your order ID as the reference.",
          allowedShippingMethodIds: method === "cod" ? ["host-delivery"] : [],
          expectedRevision: 0,
          ...(method === "bank_transfer"
            ? {
                bankAccounts: [
                  { accountName: "Store", accountNumber: "host-account", bankName: "Host Bank" },
                ],
              }
            : null),
          ...(method === "cod" ? { allowVirtualOrders: false } : null),
        },
      },
      "test-staff=admin",
      "POST",
    );
    expect(settings.status).toBe(200);
    const shopperCookie = await createCart();
    const otherShopperCookie = await createCart();
    let destinationStatus: number | undefined;
    let shippingMethodStatus: number | undefined;
    if (method === "cod") {
      setCheckoutAdjustmentsResolver(({ shippingMethodId }) => ({
        shipping: 0,
        discount: 0,
        tax: 0,
        shippingMethodId,
      }));
      await commitDocument("shipping_zone", "host-zone", {
        name: "Host delivery zone",
        order: 0,
        locations: [],
        postcodes: [],
        published: false,
      });
      await commitDocument("shipping_method", "host-delivery", {
        name: "Host delivery",
        zone: "host-zone",
        type: "flat",
        taxStatus: "none",
        order: 0,
        flatRateAmountMinor: 0,
        flatRateCurrency: "USD",
        enabled: true,
        published: false,
      });
      destinationStatus = (
        await cmsOperation(
          "tancommerceSetCheckoutDestination",
          { destination: { country: "US", region: "CA", city: "San Francisco" } },
          shopperCookie,
          "POST",
        )
      ).status;
      shippingMethodStatus = (
        await cmsOperation(
          "tancommerceSetCheckoutShippingMethod",
          { shippingMethodId: "host-delivery" },
          shopperCookie,
          "POST",
        )
      ).status;
    }
    expect(destinationStatus).toBe(method === "cod" ? 200 : undefined);
    expect(shippingMethodStatus).toBe(method === "cod" ? 200 : undefined);
    const checkoutId = await confirmCart(shopperCookie);
    const methods = await cmsOperation(
      "tancommerceListOfflinePaymentMethods",
      { checkoutId },
      shopperCookie,
    );
    expect(await methods.json()).toMatchObject({
      result: [{ method, title }],
    });
    expect(
      (
        await cmsOperation(
          "tancommerceListOfflinePaymentMethods",
          { checkoutId },
          "test-staff=editor",
        )
      ).status,
    ).toBe(401);

    const created = await cmsOperation(
      "tancommerceCreateOfflineOrder",
      { checkoutId, method },
      shopperCookie,
      "POST",
    );
    expect(created.status).toBe(200);
    const ownerOrder = await cmsOperation(
      "tancommerceGetOfflinePaymentOrder",
      { orderId: checkoutId },
      shopperCookie,
    );
    expect(await ownerOrder.json()).toMatchObject({
      result: {
        paymentStatus: "unpaid",
        offlinePayment: {
          method,
          ...(method === "bank_transfer"
            ? { bankAccounts: [{ accountNumber: "host-account" }] }
            : null),
        },
      },
    });
    expect(
      (
        await cmsOperation(
          "tancommerceGetOfflinePaymentOrder",
          { orderId: checkoutId },
          otherShopperCookie,
        )
      ).status,
    ).toBe(404);

    const staffOrder = await cmsOperation(
      "tancommerceGetOfflinePaymentOrderForStaff",
      { orderId: checkoutId },
      "test-staff=admin",
    );
    expect(staffOrder.status).toBe(200);
    const deniedRead = await cmsOperation(
      "tancommerceGetOfflinePaymentOrderForStaff",
      { orderId: checkoutId },
      "test-staff=granted",
    );
    expect(deniedRead.status).toBe(403);

    const receipt = await cmsOperation(
      receiptOperation,
      { orderId: checkoutId, requestId: crypto.randomUUID(), amount: 2300, currency: "USD" },
      "test-staff=admin",
      "POST",
    );
    expect(receipt.status).toBe(200);
    const updated = await cmsOperation(
      "tancommerceGetOfflinePaymentOrderForStaff",
      { orderId: checkoutId },
      "test-staff=admin",
    );
    expect(await updated.json()).toMatchObject({
      result: { paymentStatus: "paid", receipt: { outcome, amount: 2300, currency: "USD" } },
    });
    expect(providerInitialize).not.toHaveBeenCalled();
  },
);

it("requires explicit confirmation before cancelling an unpaid offline order", async () => {
  const { Route } = await import("../src/routes/admin.offline-payments.tsx");
  const session = normalizeSession({
    id: "admin",
    name: "Store Admin",
    email: "admin@example.test",
    role: "admin",
  });
  vi.spyOn(Route, "useRouteContext").mockReturnValue({ session });
  const order = {
    orderId: "checkout-" + "a".repeat(64),
    status: "on-hold",
    paymentStatus: "unpaid",
    amount: 2500,
    currency: "USD",
    receipt: null,
    offlinePayment: {
      method: "bank_transfer",
      title: "Bank transfer",
      description: "Transfer",
      instructions: "Use the order number",
      dueAmount: 2500,
      currency: "USD",
    },
  };
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(
      response({
        method: "bank_transfer",
        settings: {
          enabled: true,
          title: "Bank transfer",
          description: "",
          instructions: "",
          allowedShippingMethodIds: [],
          bankAccounts: [],
          revision: 0,
        },
      }),
    )
    .mockResolvedValueOnce(response(order))
    .mockResolvedValueOnce(response({ status: "cancelled" }))
    .mockResolvedValueOnce(response({ ...order, status: "cancelled" }));
  vi.stubGlobal("fetch", fetchMock);
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Offline payment administration route has no component");
  }
  await renderRouteComponent(Screen, session);
  const id = await screen.findByLabelText("Known order ID");
  fireEvent.change(id, { target: { value: order.orderId } });
  fireEvent.click(screen.getByRole("button", { name: "Look up order" }));
  const button = await screen.findByRole("button", { name: "Cancel unpaid order" });
  expect(button).toHaveProperty("disabled", true);
  fireEvent.click(
    screen.getByLabelText(
      "I verified that no funds were received and the order has not been fulfilled.",
    ),
  );
  fireEvent.click(button);
  await waitFor(() => expect(screen.getByRole("status").textContent).toContain("Order cancelled"));
  expect(JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body))).toEqual({
    orderId: order.orderId,
    confirmNoFundsReceived: true,
  });
  expect(screen.queryByRole("button", { name: "Cancel unpaid order" })).toBeNull();
});
