import { requirePermission } from "@tanstack/cms-core/server";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { configureStripeBilling, stripeRecurringRevenue } from "../src/stripe-billing.server.ts";

const { recurringRevenue, pastDueSubscriptions } = vi.hoisted(() => ({
  recurringRevenue: vi.fn(),
  pastDueSubscriptions: vi.fn(),
}));
vi.mock("@tanstack/cms-core/server", { spy: true });
vi.mock("tancommerce", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createStorefrontStripeBilling: () => ({ recurringRevenue, pastDueSubscriptions }),
}));

afterEach(() => {
  configureStripeBilling();
  vi.resetAllMocks();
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
