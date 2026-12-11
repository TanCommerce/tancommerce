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
