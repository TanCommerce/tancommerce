import { requirePermission } from "@tanstack/cms-core/server";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { configureProviderSubscriptions } from "../src/provider-subscriptions.server.ts";
import {
  configureStripeBilling,
  stripeRecurringRevenue,
  stripeStaffSubscriptions,
  stripeStaffCancellation,
  stripeStaffInvoices,
} from "../src/stripe-billing.server.ts";

const {
  recurringRevenue,
  listStaffSubscriptions,
  pastDueSubscriptions,
  setStaffCancellation,
  listStaffInvoices,
} = vi.hoisted(() => ({
  recurringRevenue: vi.fn(),
  listStaffSubscriptions: vi.fn(),
  pastDueSubscriptions: vi.fn(),
  setStaffCancellation: vi.fn(),
  listStaffInvoices: vi.fn(),
}));
vi.mock("@tanstack/cms-core/server", { spy: true });
vi.mock("tancommerce", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createStorefrontStripeBilling: () => ({
    recurringRevenue,
    listStaffSubscriptions,
    pastDueSubscriptions,
    setStaffCancellation,
    listStaffInvoices,
  }),
}));

afterEach(() => {
  configureStripeBilling();
  configureProviderSubscriptions();
  vi.resetAllMocks();
  vi.unstubAllEnvs();
});

it("allows interactive staff and denies anonymous and scoped sessions before reading billing data", async () => {
  configureStripeBilling({
    secretKey: "sk_test_fixture",
    webhookSecret: "whsec_fixture",
    planLabel: "Test plan",
    priceId: "price_fixture",
    resolveCustomer: async () => null,
  });
  const request = new Request("https://store.example.test/admin/recurring-revenue");
  const editor: Awaited<ReturnType<typeof requirePermission>> = {
    isAuthenticated: true,
    isAdmin: false,
    user: { id: "editor", role: "editor" },
    role: "editor",
    permissions: ["content.read"],
  };
  vi.mocked(requirePermission)
    .mockRejectedValueOnce(new Error("unauthenticated"))
    .mockResolvedValueOnce({ ...editor, scope: { apiKeyId: "key_fixture" } })
    .mockResolvedValue(editor);
  const report = { livemode: false, unsupported: 0, byCurrency: [] };
  recurringRevenue.mockResolvedValue(report);
  const pastDue = { livemode: false, count: 1, prices: [] };
  pastDueSubscriptions
    .mockResolvedValueOnce(pastDue)
    .mockRejectedValueOnce(new Error("provider unavailable"));

  await expect(stripeRecurringRevenue(request)).resolves.toEqual({ kind: "forbidden" });
  await expect(stripeRecurringRevenue(request)).resolves.toEqual({ kind: "forbidden" });
  expect(recurringRevenue).not.toHaveBeenCalled();
  expect(pastDueSubscriptions).not.toHaveBeenCalled();
  await expect(stripeRecurringRevenue(request)).resolves.toEqual({
    kind: "report",
    report,
    pastDue,
  });
  await expect(stripeRecurringRevenue(request)).resolves.toEqual({
    kind: "report",
    report,
    pastDue: null,
  });
  expect(requirePermission).toHaveBeenLastCalledWith("content.read", request);
  expect(recurringRevenue).toHaveBeenCalledTimes(2);
  expect(pastDueSubscriptions).toHaveBeenCalledTimes(2);
});

it("checks staff access before listing subscriptions and forwards the selected status", async () => {
  configureStripeBilling({
    secretKey: "sk_test_fixture",
    webhookSecret: "whsec_fixture",
    planLabel: "Test plan",
    priceId: "price_fixture",
    resolveCustomer: async () => null,
  });
  const request = new Request("https://store.example.test/admin/stripe-subscriptions");
  const editor = {
    isAuthenticated: true,
    isAdmin: false,
    user: { id: "editor", role: "editor" as const },
    role: "editor" as const,
    permissions: [] as const,
  };
  vi.mocked(requirePermission)
    .mockResolvedValueOnce({ ...editor, permissions: ["content.read"], role: "viewer" })
    .mockResolvedValueOnce({
      ...editor,
      permissions: ["content.read"],
      scope: { collections: ["product"] },
    })
    .mockResolvedValueOnce({ ...editor, permissions: ["content.read"] });
  const input = { status: "past_due" as const };
  await expect(stripeStaffSubscriptions(request, input)).resolves.toEqual({ kind: "forbidden" });
  await expect(stripeStaffSubscriptions(request, input)).resolves.toEqual({ kind: "forbidden" });
  expect(listStaffSubscriptions).not.toHaveBeenCalled();
  const list = { items: [], nextCursor: null, livemode: false };
  listStaffSubscriptions.mockResolvedValueOnce(list);
  await expect(stripeStaffSubscriptions(request, input)).resolves.toEqual({ kind: "list", list });
  expect(listStaffSubscriptions).toHaveBeenCalledExactlyOnceWith(input);
});

it("requires a same-origin post and publishing staff for cancellation", async () => {
  vi.stubEnv("TANCOMMERCE_SITE_ORIGIN", "https://store.example.test");
  configureStripeBilling({
    secretKey: "sk_test_fixture",
    webhookSecret: "whsec_fixture",
    planLabel: "Test plan",
    priceId: "price_fixture",
    resolveCustomer: async () => null,
  });
  const admin = {
    isAuthenticated: true,
    isAdmin: true,
    role: "admin" as const,
    user: { id: "staff-actor", role: "admin" as const },
    permissions: [],
  };
  vi.mocked(requirePermission)
    .mockRejectedValueOnce(new Error("publishing required"))
    .mockResolvedValueOnce({ ...admin, scope: { apiKeyId: "api-key" } })
    .mockResolvedValueOnce(admin);
  const input = {
    signupId: "ec15e52a-6ea7-4fab-a74c-a8ef84413dad",
    requestId: "ec15e52a-6ea7-4fab-a74c-a8ef84413dab",
    cancel: true,
  };
  const submit = (origin: string) =>
    stripeStaffCancellation(
      new Request("https://store.example.test/admin/stripe-subscriptions", {
        method: "POST",
        headers: { origin },
      }),
      input,
    );
  await expect(submit("https://other.example.test")).resolves.toBe("forbidden");
  expect(requirePermission).not.toHaveBeenCalled();
  await expect(submit("https://store.example.test")).resolves.toBe("forbidden");
  await expect(submit("https://store.example.test")).resolves.toBe("forbidden");
  expect(setStaffCancellation).not.toHaveBeenCalled();
  setStaffCancellation.mockResolvedValueOnce(true);
  await expect(submit("https://store.example.test")).resolves.toBe("updated");
  expect(requirePermission).toHaveBeenLastCalledWith("content.publish", expect.any(Request));
  expect(setStaffCancellation).toHaveBeenCalledExactlyOnceWith({ ...input, actor: "staff-actor" });
});

it("allows only unscoped interactive staff to read invoice evidence", async () => {
  configureStripeBilling({
    secretKey: "sk_test_fixture",
    webhookSecret: "whsec_fixture",
    planLabel: "Test plan",
    priceId: "price_fixture",
    resolveCustomer: async () => null,
  });
  const request = new Request("https://store.example.test/admin/stripe-subscriptions");
  const editor: Awaited<ReturnType<typeof requirePermission>> = {
    isAuthenticated: true,
    isAdmin: false,
    user: { id: "editor", role: "editor" },
    role: "editor",
    permissions: ["content.read"],
  };
  vi.mocked(requirePermission)
    .mockResolvedValueOnce({ ...editor, role: "viewer" })
    .mockResolvedValueOnce({ ...editor, scope: { collections: ["product"] } })
    .mockResolvedValueOnce(editor);
  const input = { signupId: "ec15e52a-6ea7-4fab-a74c-a8ef84413dad" };
  await expect(stripeStaffInvoices(request, input)).resolves.toBeNull();
  await expect(stripeStaffInvoices(request, input)).resolves.toBeNull();
  expect(listStaffInvoices).not.toHaveBeenCalled();
  const result = { invoices: [], hasMore: false };
  listStaffInvoices.mockResolvedValueOnce(result);
  await expect(stripeStaffInvoices(request, input)).resolves.toEqual(result);
  expect(listStaffInvoices).toHaveBeenCalledExactlyOnceWith(input);
});

it("reports Paystack attention with verified bindings when Stripe is disabled", async () => {
  const first = { subscriptionCode: "SUB_one", customerCode: "CUS_one", planCode: "PLN_plan" };
  const second = { subscriptionCode: "SUB_two", customerCode: "CUS_two", planCode: "PLN_plan" };
  const read = vi
    .fn()
    .mockResolvedValueOnce({ status: "attention" })
    .mockResolvedValueOnce({ status: "active" });
  const listReportBindings = vi.fn(async function* () {
    yield first;
    yield first;
    yield second;
  });
  configureProviderSubscriptions({
    paystack: {
      resolveBinding: async () => null,
      listReportBindings,
      client: { read, managementUrl: async () => "" },
    },
  });
  const request = new Request("https://store.example.test/admin/recurring-revenue");
  vi.mocked(requirePermission).mockRejectedValueOnce(new Error("Forbidden"));
  await expect(stripeRecurringRevenue(request)).resolves.toEqual({ kind: "forbidden" });
  expect(listReportBindings).not.toHaveBeenCalled();
  vi.mocked(requirePermission).mockResolvedValue({
    isAuthenticated: true,
    isAdmin: false,
    user: { id: "editor", role: "editor" },
    role: "editor",
    permissions: ["content.read"],
  });
  await expect(stripeRecurringRevenue(request)).resolves.toEqual({
    kind: "unconfigured",
    paystack: { count: 1 },
  });
  expect(read.mock.calls).toEqual([[first], [second]]);
  read.mockRejectedValueOnce(new Error("Provider unavailable"));
  await expect(stripeRecurringRevenue(request)).resolves.toEqual({
    kind: "unconfigured",
    paystack: null,
  });
});
