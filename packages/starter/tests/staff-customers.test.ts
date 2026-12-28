import { normalizeSession } from "@tanstack/cms-core";
import { requirePermission } from "@tanstack/cms-core/server";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { configureStaffCustomers, readStaffCustomers } from "../src/staff-customers.server.ts";

vi.mock("@tanstack/cms-core/server", { spy: true });

const reference = "ec15e52a-6ea7-4fab-a74c-a8ef84413dad";
const nextCursor = "ec15e52a-6ea7-4fab-a74c-a8ef84413dab";
const request = new Request("https://store.example.test/admin/customers");
const staff = normalizeSession({ id: "editor", role: "editor" });
const customer = {
  reference,
  email: "fixture@example.test",
  joinedAt: "2026-12-01T12:00:00.000Z",
  kind: "account" as const,
  orderCount: 1,
};

afterEach(() => {
  configureStaffCustomers();
  vi.resetAllMocks();
});

it("checks staff scope before reading private customers", async () => {
  const list = vi.fn(async () => ({ items: [customer], nextCursor: null }));
  configureStaffCustomers({ list, read: async () => null });
  vi.mocked(requirePermission)
    .mockRejectedValueOnce(new Error("signed out"))
    .mockResolvedValueOnce({ ...staff, role: "viewer" })
    .mockResolvedValueOnce({ ...staff, scope: { collections: ["product"] } });
  for (let attempt = 0; attempt < 3; attempt++) {
    await expect(readStaffCustomers(request, {})).resolves.toEqual({ kind: "forbidden" });
  }
  expect(list).not.toHaveBeenCalled();
});

it("passes validated directory filters and strips provider and host identifiers", async () => {
  vi.mocked(requirePermission).mockResolvedValue(staff);
  const list = vi.fn(async () => ({
    items: [{ ...customer, stripeCustomerId: "cus_private" }],
    nextCursor,
  }));
  configureStaffCustomers({
    list,
    read: async () => ({
      customer: { ...customer, owner: "host-private" },
      orders: [{ orderId: "order-fixture", orderNumber: "TC-100" }],
      subscriptions: [{ reference: nextCursor, provider: "stripe", status: "active" }],
    }),
  });
  const filter = { search: " fixture ", from: "2026-12-01", to: "" };
  await expect(readStaffCustomers(request, filter)).resolves.toEqual({
    kind: "list",
    page: { items: [customer], nextCursor },
  });
  expect(list).toHaveBeenCalledExactlyOnceWith({
    request,
    session: staff,
    limit: 25,
    search: "fixture",
    from: "2026-12-01",
    to: undefined,
    cursor: undefined,
  });
  await expect(readStaffCustomers(request, { customer: reference })).resolves.toEqual({
    kind: "customer",
    detail: {
      customer,
      orders: [{ orderId: "order-fixture", orderNumber: "TC-100" }],
      subscriptions: [{ reference: nextCursor, provider: "stripe", status: "active" }],
    },
  });
  await expect(readStaffCustomers(request, { customer: nextCursor })).resolves.toEqual({
    kind: "unavailable",
  });
});
