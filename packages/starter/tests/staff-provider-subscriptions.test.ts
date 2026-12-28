import { requirePermission } from "@tanstack/cms-core/server";
import { afterEach, expect, it, vi } from "vite-plus/test";
import {
  configureProviderSubscriptions,
  readStaffProviderSubscriptions,
  updateStaffProviderSubscription,
} from "../src/provider-subscriptions.server.ts";

vi.mock("@tanstack/cms-core/server", { spy: true });
const request = new Request("https://store.example.test/admin/provider-subscriptions");
const staff: Awaited<ReturnType<typeof requirePermission>> = {
  isAuthenticated: true,
  isAdmin: false,
  user: { id: "editor", role: "editor" },
  role: "editor",
  permissions: ["content.read"],
};
const reference = "ec15e52a-6ea7-4fab-a74c-a8ef84413dad";
const next = "ec15e52a-6ea7-4fab-a74c-a8ef84413dab";
const paystackBinding = {
  subscriptionCode: "SUB_fixture",
  customerCode: "CUS_fixture",
  planCode: "PLN_fixture",
};
const flutterwaveBinding = {
  subscriptionId: 10,
  customerId: 20,
  planId: 30,
  email: "fixture@example.test",
};

afterEach(() => {
  configureProviderSubscriptions();
  vi.resetAllMocks();
  vi.unstubAllEnvs();
});

it("pages verified bindings and returns only local references and provider status", async () => {
  vi.mocked(requirePermission).mockResolvedValue(staff);
  const paystackPage = vi
    .fn()
    .mockResolvedValueOnce({ items: [{ reference, binding: paystackBinding }], nextCursor: next })
    .mockResolvedValueOnce({ items: [], nextCursor: null });
  const flutterwavePage = vi.fn(async () => ({
    items: [{ reference, binding: flutterwaveBinding }],
    nextCursor: null,
  }));
  const paystackRead = vi.fn(async () => ({ status: "attention", customerCode: "CUS_fixture" }));
  const flutterwaveRead = vi.fn(async () => ({
    status: "active",
    email: flutterwaveBinding.email,
  }));
  configureProviderSubscriptions({
    paystack: {
      resolveBinding: async () => null,
      listStaffBindings: paystackPage,
      client: { read: paystackRead, managementUrl: async () => "" },
    },
    flutterwave: {
      resolveBinding: async () => null,
      listStaffBindings: flutterwavePage,
      client: { read: flutterwaveRead, cancel: async () => ({ status: "cancelled" }) },
    },
  });

  await expect(readStaffProviderSubscriptions(request, { provider: "paystack" })).resolves.toEqual({
    canCancel: false,
    canActivate: false,
    kind: "list",
    items: [{ reference, status: "attention" }],
    nextCursor: next,
  });
  await expect(
    readStaffProviderSubscriptions(request, { provider: "paystack", cursor: next }),
  ).resolves.toEqual({
    canCancel: false,
    canActivate: false,
    kind: "list",
    items: [],
    nextCursor: null,
  });
  expect(paystackPage).toHaveBeenLastCalledWith({ cursor: next, limit: 25 });
  expect(paystackRead).toHaveBeenCalledExactlyOnceWith(paystackBinding);
  await expect(
    readStaffProviderSubscriptions(request, { provider: "flutterwave" }),
  ).resolves.toEqual({
    canCancel: false,
    canActivate: false,
    kind: "list",
    items: [{ reference, status: "active" }],
    nextCursor: null,
  });
  expect(flutterwaveRead).toHaveBeenCalledExactlyOnceWith(flutterwaveBinding);
});

it("denies low privilege and scoped sessions before asking the host for bindings", async () => {
  const listStaffBindings = vi.fn(async () => ({ items: [], nextCursor: null }));
  configureProviderSubscriptions({
    flutterwave: {
      resolveBinding: async () => null,
      listStaffBindings,
      client: {
        read: async () => ({ status: "active" }),
        cancel: async () => ({ status: "cancelled" }),
      },
    },
  });
  vi.mocked(requirePermission)
    .mockRejectedValueOnce(new Error("signed out"))
    .mockResolvedValueOnce({ ...staff, role: "viewer" })
    .mockResolvedValueOnce({ ...staff, scope: { apiKeyId: "scoped" } });
  for (let attempt = 0; attempt < 3; attempt++) {
    await expect(
      readStaffProviderSubscriptions(request, { provider: "flutterwave" }),
    ).resolves.toEqual({
      kind: "forbidden",
    });
  }
  expect(listStaffBindings).not.toHaveBeenCalled();
});

it("distinguishes absent host configuration, invalid pages, and a failed provider read", async () => {
  vi.mocked(requirePermission).mockResolvedValue(staff);
  const input = { provider: "paystack" as const };
  await expect(readStaffProviderSubscriptions(request, input)).resolves.toEqual({
    kind: "unconfigured",
  });
  configureProviderSubscriptions({
    paystack: {
      resolveBinding: async () => null,
      listStaffBindings: vi
        .fn()
        .mockResolvedValueOnce({
          items: [{ reference: "CUS_fixture", binding: paystackBinding }],
          nextCursor: null,
        })
        .mockResolvedValueOnce({
          items: [{ reference, binding: paystackBinding }],
          nextCursor: null,
        }),
      client: {
        read: async () => {
          throw new Error("private provider evidence");
        },
        managementUrl: async () => "",
      },
    },
  });
  await expect(readStaffProviderSubscriptions(request, input)).resolves.toEqual({
    kind: "unavailable",
  });
  await expect(readStaffProviderSubscriptions(request, input)).resolves.toEqual({
    canCancel: false,
    canActivate: false,
    kind: "list",
    items: [{ reference, status: "unavailable" }],
    nextCursor: null,
  });
});

it("records publishing staff intent and reads back the result before confirming a Flutterwave change", async () => {
  vi.stubEnv("TANCOMMERCE_SITE_ORIGIN", request.url.split("/admin")[0]);
  vi.mocked(requirePermission)
    .mockRejectedValueOnce(new Error("publishing permission required"))
    .mockResolvedValue(staff);
  const resolveBinding = vi.fn(async () => flutterwaveBinding);
  const recordIntent = vi.fn(async () => {});
  const activate = vi.fn(async () => ({ status: "active" }));
  const cancel = vi.fn(async () => ({ status: "cancelled" }));
  const read = vi
    .fn()
    .mockResolvedValueOnce({ status: "cancelled" })
    .mockResolvedValueOnce({ status: "active" });
  configureProviderSubscriptions({
    flutterwave: {
      resolveBinding: async () => null,
      staffLifecycle: { resolveBinding, recordIntent },
      client: { read, cancel, activate },
    },
  });
  const post = (origin: string) =>
    new Request(request.url, { method: "POST", headers: { origin } });
  const action = {
    provider: "flutterwave" as const,
    reference,
    requestId: next,
    action: "activate" as const,
  };
  const sameOrigin = new URL(request.url).origin;
  await expect(updateStaffProviderSubscription(post("https://example.org"), action)).resolves.toBe(
    "forbidden",
  );
  await expect(updateStaffProviderSubscription(post(sameOrigin), action)).resolves.toBe(
    "forbidden",
  );
  expect(resolveBinding).not.toHaveBeenCalled();
  await expect(updateStaffProviderSubscription(post(sameOrigin), action)).resolves.toBe(
    "unavailable",
  );
  await expect(updateStaffProviderSubscription(post(sameOrigin), action)).resolves.toBe("updated");
  expect(requirePermission).toHaveBeenLastCalledWith("content.publish", expect.any(Request));
  expect(recordIntent).toHaveBeenCalledWith({
    reference,
    requestId: next,
    action: "activate",
    actor: "editor",
  });
  expect(activate).toHaveBeenCalledWith(flutterwaveBinding);
  expect(cancel).not.toHaveBeenCalled();
});

it("disables Paystack renewal only for a resolved binding and confirms non-renewing", async () => {
  const origin = new URL(request.url).origin;
  vi.stubEnv("TANCOMMERCE_SITE_ORIGIN", origin);
  vi.mocked(requirePermission).mockResolvedValue(staff);
  const resolveBinding = vi.fn(async (id: string) => (id === reference ? paystackBinding : null));
  const recordIntent = vi.fn(async () => {});
  const disable = vi.fn(async () => ({ status: "non-renewing" }));
  configureProviderSubscriptions({
    paystack: {
      resolveBinding: async () => null,
      staffLifecycle: { resolveBinding, recordIntent },
      client: {
        read: async () => ({ status: "non-renewing" }),
        managementUrl: async () => "",
        disable,
      },
    },
  });
  const post = new Request(request.url, { method: "POST", headers: { origin } });
  const action = {
    provider: "paystack" as const,
    reference,
    requestId: next,
    action: "cancel" as const,
  };
  await expect(updateStaffProviderSubscription(post, { ...action, reference: next })).resolves.toBe(
    "unavailable",
  );
  expect(disable).not.toHaveBeenCalled();
  await expect(updateStaffProviderSubscription(post, action)).resolves.toBe("updated");
  expect(recordIntent).toHaveBeenCalledExactlyOnceWith({
    reference,
    requestId: next,
    action: "cancel",
    actor: "editor",
  });
  await expect(
    updateStaffProviderSubscription(post, { ...action, action: "activate" }),
  ).resolves.toBe("unavailable");
  expect(disable).toHaveBeenCalledExactlyOnceWith(paystackBinding);
});
