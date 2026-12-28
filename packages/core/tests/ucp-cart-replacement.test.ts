import { expect, it, vi } from "vite-plus/test";
import { getCart, replaceUcpCartItems } from "../src/cart-store.ts";
import { origin } from "./checkout-fixture.ts";

const request = new Request(origin);
const items = [{ variantId: "sand", quantity: 2 }];

it("creates and replaces server-priced items in a private cart", async () => {
  const cart = await replaceUcpCartItems("ucp-cart-a", "shopper-a", "create", items, request);
  expect(cart.items).toMatchObject([
    { variantId: "sand", quantity: 2, unitAmount: 2300, currency: "USD" },
  ]);
  expect((await getCart("ucp-cart-a", "shopper-b")).items).toEqual([]);
  await expect(
    replaceUcpCartItems("ucp-cart-a", "shopper-a", "create", items, request),
  ).rejects.toThrow("unavailable");
  await expect(
    replaceUcpCartItems("ucp-cart-a", "shopper-b", "replace", items, request),
  ).rejects.toThrow("unavailable");
  const updated = await replaceUcpCartItems(
    "ucp-cart-a",
    "shopper-a",
    "replace",
    [{ variantId: "sand", quantity: 1 }],
    request,
  );
  expect(updated.items).toMatchObject([{ variantId: "sand", quantity: 1, unitAmount: 2300 }]);
}, 30_000);

it("rejects invalid or unavailable items without partially replacing the cart", async () => {
  await replaceUcpCartItems("ucp-cart-b", "shopper-a", "create", items, request);
  await expect(
    replaceUcpCartItems(
      "ucp-cart-b",
      "shopper-a",
      "replace",
      [...items, { variantId: "missing", quantity: 1 }],
      request,
    ),
  ).rejects.toThrow();
  await expect(
    replaceUcpCartItems("ucp-cart-b", "shopper-a", "replace", [...items, ...items], request),
  ).rejects.toThrow("Invalid");
  await expect(
    replaceUcpCartItems(
      "ucp-cart-b",
      "shopper-a",
      "replace",
      [{ variantId: "sand", quantity: 0 }],
      request,
    ),
  ).rejects.toThrow("Invalid");
  expect((await getCart("ucp-cart-b", "shopper-a")).items).toMatchObject(items);
}, 30_000);

it("runs cart validation before committing any replacement", async () => {
  const validate = vi.fn(async () => ({
    version: "v1",
    issues: [{ code: "blocked", message: "Blocked" }],
  }));
  await replaceUcpCartItems("ucp-cart-c", "shopper-a", "create", items, request);
  await expect(
    replaceUcpCartItems(
      "ucp-cart-c",
      "shopper-a",
      "replace",
      [{ variantId: "sand", quantity: 1 }],
      request,
      [{ id: "test", validate }],
    ),
  ).rejects.toThrow();
  expect(validate).toHaveBeenCalledOnce();
  expect((await getCart("ucp-cart-c", "shopper-a")).items).toMatchObject(items);
}, 30_000);
