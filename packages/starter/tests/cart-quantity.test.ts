import { commitDocument } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { addToCart } from "../src/checkout-host.ts";
import { cmsOperation, origin } from "./checkout-host-fixture.ts";
import { z } from "zod";

function post(quantity: string, cookie = "") {
  return addToCart(
    new Request(origin + "/checkout/cart", {
      method: "POST",
      headers: { origin, cookie },
      body: new URLSearchParams({ variantId: "large", quantity }),
    }),
  );
}

it("sets the shopper's requested quantity and rejects invalid quantities", async () => {
  await commitDocument("product_variant", "large", {
    product: "mug",
    sku: "LARGE",
    priceCents: 2300,
    currency: "USD",
    inventory: 5,
    published: true,
  });
  const stale = `tancommerce-shopper=${"A".repeat(43)}.1700000000.${"A".repeat(43)}`;
  const added = await post("3", stale);
  expect(added.status).toBe(303);
  const cookie = z.string().parse(added.headers.get("set-cookie")).split(";")[0];
  const cart = await cmsOperation("tancommerceGetCart", {}, cookie);
  expect(await cart.json()).toMatchObject({
    result: { items: [{ variantId: "large", quantity: 3 }] },
  });
  expect((await post("-1", cookie)).status).toBe(400);
  const unchanged = await cmsOperation("tancommerceGetCart", {}, cookie);
  expect(await unchanged.json()).toMatchObject({
    result: { items: [{ variantId: "large", quantity: 3 }] },
  });
  expect((await post("0", cookie)).status).toBe(303);
  const removed = await cmsOperation("tancommerceGetCart", {}, cookie);
  expect(await removed.json()).toMatchObject({ result: { items: [] } });
});

const postGroup = (entries: Array<[string, string]>, cookie = "", requestOrigin = origin) =>
  addToCart(
    new Request(origin + "/checkout/cart", {
      method: "POST",
      headers: { origin: requestOrigin, cookie },
      body: new URLSearchParams(entries),
    }),
  );

it("posts grouped quantities together and rejects malformed or cross-origin forms", async () => {
  await commitDocument("product", "group-starter", {
    title: "Mug group",
    productType: "grouped",
    groupedProducts: ["mug"],
    published: true,
  });
  const entries: Array<[string, string]> = [
    ["groupId", "group-starter"],
    ["groupQuantity:sand", "1"],
  ];
  expect((await postGroup(entries, "", "https://other.example")).status).toBe(403);
  expect(
    (
      await postGroup([
        ["groupId", "group-starter"],
        ["groupQuantity:sand", "-1"],
      ])
    ).status,
  ).toBe(400);
  expect(
    (
      await postGroup([
        ["groupId", "group-starter"],
        ["groupQuantity:sand", "0"],
      ])
    ).status,
  ).toBe(400);
  expect((await postGroup([...entries, ["groupQuantity:sand", "1"]])).status).toBe(400);
  const added = await postGroup(entries);
  expect(added.status).toBe(303);
  const cookie = z.string().parse(added.headers.get("set-cookie")).split(";")[0];
  expect(await (await cmsOperation("tancommerceGetCart", {}, cookie)).json()).toMatchObject({
    result: { items: [{ variantId: "sand", quantity: 1 }] },
  });
});

function addWithNavigation(headers: Record<string, string>) {
  return addToCart(
    new Request(origin + "/checkout/cart", {
      method: "POST",
      headers: { origin, ...headers },
      body: new URLSearchParams({ variantId: "sand" }),
    }),
  );
}

it("honors cart navigation after a successful addition without accepting external redirects", async () => {
  const ordinary = await addWithNavigation({ referer: origin + "/products/mug" });
  expect(ordinary.headers.get("location")).toBe("/products/mug");
  const external = await addWithNavigation({ referer: "https://attacker.example/path" });
  expect(external.headers.get("location")).toBe("/checkout");
  const ambiguous = await addWithNavigation({ referer: origin + "//attacker.example/path" });
  expect(ambiguous.headers.get("location")).toBe("/checkout");

  await commitDocument("store_settings", "cart-navigation", {
    key: "cart_redirect_after_add",
    valueJson: "yes",
    published: false,
  });
  const redirected = await addWithNavigation({ referer: origin + "/products/mug" });
  expect(redirected.headers.get("location")).toBe("/checkout");
  const enhanced = await addWithNavigation({ accept: "application/json" });
  expect(enhanced.status).toBe(200);
  expect(await enhanced.json()).toEqual({ redirectAfterAdd: true });
});
