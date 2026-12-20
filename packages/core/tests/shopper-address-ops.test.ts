import { CmsError } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import { publicContext } from "@tanstack/cms-core/server";
import { expect, it, vi } from "vite-plus/test";
import { shopperAddressOps } from "../src/shopper-address-ops.ts";

function accountContext(): CmsOpContext {
  return {
    actor: "api",
    request: new Request("https://store.example.test/api/cms/v1/ops"),
    access: publicContext(),
    session: {
      isAuthenticated: true,
      isAdmin: false,
      role: "shopper",
      user: { id: "staff-user" },
      permissions: [],
    },
  };
}

it("rejects agents and API-key sessions before resolving the owner or address book", async () => {
  const resolveKind = vi.fn(async () => "account" as const);
  const resolveOwner = vi.fn(async () => "account:alice");
  const read = vi.fn(async () => ({ billing: null, shipping: null }));
  const [getAddresses] = shopperAddressOps(resolveOwner, resolveKind, { read, save: vi.fn() });
  const base = accountContext();
  const deniedContexts: Array<CmsOpContext> = [
    { ...base, actor: "agent" },
    { ...base, session: { ...base.session, agent: "cms-agent" } },
    { ...base, session: { ...base.session, scope: { apiKeyId: "cms-key" } } },
  ];

  for (const context of deniedContexts) {
    await expect(getAddresses.run({}, context)).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
  }

  expect(resolveKind).not.toHaveBeenCalled();
  expect(resolveOwner).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
});

it("hides host identity errors and malformed stored addresses behind a generic failure", async () => {
  const addressBook = {
    read: vi.fn(async () => ({
      billing: {
        firstName: "Private value",
        lastName: "Example",
        address1: "1 Example Road",
        city: "Auckland",
        country: "NZL",
      },
      shipping: null,
    })),
    save: async () => {},
  };
  const [getAddresses] = shopperAddressOps(
    async () => "account:alice",
    async () => {
      throw new CmsError("private host authorization detail", "FORBIDDEN");
    },
    addressBook,
  );

  await expect(getAddresses.run({}, accountContext())).rejects.toMatchObject({
    code: "INTERNAL",
    message: "Shopper identity is unavailable.",
  });
  expect(addressBook.read).not.toHaveBeenCalled();

  const [readMalformedAddresses] = shopperAddressOps(
    async () => "account:alice",
    async () => "account" as const,
    addressBook,
  );
  await expect(readMalformedAddresses.run({}, accountContext())).rejects.toMatchObject({
    code: "INTERNAL",
    message: "Saved shopper addresses are unavailable.",
  });
});

it("reports an absent address adapter and rejects writes without exposing host details", async () => {
  const [getAddresses, saveAddress] = shopperAddressOps(
    async () => "account:alice",
    async () => "account" as const,
    undefined,
  );

  await expect(getAddresses.run({}, accountContext())).resolves.toEqual({
    configured: false,
    billing: null,
    shipping: null,
  });
  await expect(
    saveAddress.run({ kind: "billing", address: null }, accountContext()),
  ).rejects.toMatchObject({
    code: "NOT_CONFIGURED",
    message: "Saved shopper addresses are not configured by this host.",
  });
});
