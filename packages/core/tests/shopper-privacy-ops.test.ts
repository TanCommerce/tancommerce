import type { CmsOpContext } from "@tanstack/cms-core";
import { publicContext } from "@tanstack/cms-core/server";
import { expect, it, vi } from "vite-plus/test";
import { shopperPrivacyOps } from "../src/shopper-privacy-ops.ts";
import { listShopperOrders } from "../src/shopper-order-history.ts";
import type { shopperOrderIdSchema } from "../src/shopper-order-history.ts";

vi.mock("../src/shopper-product-lists.ts", () => ({
  exportSavedProductLists: vi.fn(async () => []),
}));

vi.mock("../src/shopper-order-history.ts", async (importOriginal) => ({
  ...(await importOriginal<{ shopperOrderIdSchema: typeof shopperOrderIdSchema }>()),
  listShopperOrders: vi.fn(),
  exportShopperOrder: vi.fn(),
}));

function context(): CmsOpContext {
  return {
    actor: "api",
    request: new Request("https://store.example.test/api/cms/v1/ops"),
    access: publicContext(),
    session: {
      isAuthenticated: true,
      isAdmin: false,
      role: "shopper",
      user: { id: "shopper" },
      permissions: [],
    },
  };
}

it("rejects agents, API keys, guests and unavailable account identity before reading data", async () => {
  const resolveOwner = vi.fn(async () => "account:alice");
  const resolveKind = vi.fn(async () => "account" as const);
  const read = vi.fn(async () => ({ billing: null, shipping: null }));
  const [operation] = shopperPrivacyOps("store", resolveOwner, resolveKind, {
    read,
    save: vi.fn(),
  });
  const base = context();
  for (const denied of [
    { ...base, actor: "agent" },
    { ...base, session: { ...base.session, agent: "agent" } },
    { ...base, session: { ...base.session, scope: { apiKeyId: "key" } } },
  ]) {
    await expect(operation.run({ limit: 25 }, denied)).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
  }
  expect(resolveKind).not.toHaveBeenCalled();
  expect(resolveOwner).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
  const [guest] = shopperPrivacyOps("store", resolveOwner, () => "guest", { read, save: vi.fn() });
  await expect(guest.run({ limit: 25 }, base)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  const [unconfigured] = shopperPrivacyOps("store", resolveOwner, undefined, undefined);
  await expect(unconfigured.run({ limit: 25 }, base)).rejects.toMatchObject({
    code: "NOT_CONFIGURED",
  });
  expect(resolveOwner).not.toHaveBeenCalled();
});

it("uses the host-resolved account for address export and hides adapter failures", async () => {
  vi.mocked(listShopperOrders).mockResolvedValue({ items: [], nextCursor: null });
  const read = vi.fn(async () => ({
    billing: {
      firstName: "Alice",
      lastName: "Example",
      address1: "1 Main Street",
      city: "Accra",
      country: "GH",
    },
    shipping: null,
  }));
  const [operation] = shopperPrivacyOps(
    "store",
    () => "account:alice",
    () => "account",
    {
      read,
      save: vi.fn(),
    },
  );
  const ctx = context();
  await expect(operation.run({ limit: 25 }, ctx)).resolves.toMatchObject({
    addresses: { status: "available", billing: { firstName: "Alice" }, shipping: null },
  });
  expect(read).toHaveBeenCalledWith({ request: ctx.request, owner: "account:alice" });
  await expect(
    operation.run({ cursor: "checkout-" + "a".repeat(64), limit: 25 }, ctx),
  ).resolves.toMatchObject({
    addresses: null,
  });
  expect(read).toHaveBeenCalledTimes(1);
  read.mockRejectedValueOnce(new Error("private host details"));
  await expect(operation.run({ limit: 25 }, ctx)).rejects.toMatchObject({
    code: "INTERNAL",
    message: "Saved shopper addresses are unavailable.",
  });
});
