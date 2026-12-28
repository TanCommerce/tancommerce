import { getAs, publicContext } from "@tanstack/cms-core/server";
import { expect, it, vi } from "vite-plus/test";
import {
  cancelUcpCheckoutSession,
  createUcpCheckoutSession,
  getUcpCheckoutSession,
} from "../src/ucp-checkout-session.ts";
import { context, origin, owner, setItem } from "./checkout-fixture.ts";

const binding = { store: "store-a", cartName: "tancommerce", owner: "shopper:first" };
const pricing = { request: new Request(origin) };
const expiry = () => new Date(Date.now() + 60_000).toISOString();

it("reuses an active cart handoff and protects it from other shoppers", async () => {
  await setItem(owner, "sand", 1);
  const first = await createUcpCheckoutSession(binding, expiry(), pricing);
  expect(await createUcpCheckoutSession(binding, expiry(), pricing)).toEqual(first);
  expect(await getUcpCheckoutSession(binding, first.id)).toEqual(first);
  expect(await getUcpCheckoutSession({ ...binding, owner: "other" }, first.id)).toBeNull();
  expect(await cancelUcpCheckoutSession({ ...binding, store: "other" }, first.id)).toBeNull();
  expect(await getAs(context, { collection: "ucp_checkout_session", id: first.id })).not.toBeNull();
  expect(
    await getAs(publicContext(), { collection: "ucp_checkout_session", id: first.id }),
  ).toBeNull();
  expect(await cancelUcpCheckoutSession(binding, first.id)).toMatchObject({
    id: first.id,
    state: "canceled",
  });
  expect(await getUcpCheckoutSession(binding, first.id)).toBeNull();
  expect(await cancelUcpCheckoutSession(binding, first.id)).toBeNull();
  const next = await createUcpCheckoutSession(binding, expiry(), pricing);
  expect(next.id).not.toBe(first.id);
}, 30_000);

it("rejects expired and malformed sessions and replaces expired handoffs", async () => {
  await setItem(owner, "sand", 1);
  const expiresAt = expiry();
  const first = await createUcpCheckoutSession(binding, expiresAt, pricing);
  const now = vi.spyOn(Date, "now").mockReturnValue(Date.parse(expiresAt) + 1);
  try {
    expect(await getUcpCheckoutSession(binding, first.id)).toBeNull();
    expect(await cancelUcpCheckoutSession(binding, first.id)).toBeNull();
    expect(await getUcpCheckoutSession(binding, "invalid")).toBeNull();
    await expect(createUcpCheckoutSession(binding, expiresAt, pricing)).rejects.toThrow("expiry");
    const next = await createUcpCheckoutSession(
      binding,
      new Date(Date.parse(expiresAt) + 60_000).toISOString(),
      pricing,
    );
    expect(next.id).not.toBe(first.id);
  } finally {
    now.mockRestore();
  }
}, 30_000);

it("does not create a session for an empty cart", async () => {
  await expect(
    createUcpCheckoutSession({ ...binding, owner: "empty" }, expiry(), pricing),
  ).rejects.toThrow();
}, 30_000);

it("keeps the checkout item selection when the source cart changes", async () => {
  await setItem(owner, "sand", 1);
  const first = await createUcpCheckoutSession(binding, expiry(), pricing);
  await setItem(owner, "sand", 2);
  expect(await getUcpCheckoutSession(binding, first.id)).toMatchObject({
    items: [{ variantId: "sand", quantity: 1 }],
  });
  expect(await createUcpCheckoutSession(binding, expiry(), pricing)).toEqual(first);
  await setItem(owner, "sand", 0);
  expect(await createUcpCheckoutSession(binding, expiry(), pricing)).toEqual(first);
}, 30_000);
