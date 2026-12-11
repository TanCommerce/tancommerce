import { expect, it } from "vite-plus/test";
import { addToCart } from "../src/checkout-host.ts";
import { cmsOperation, origin } from "./checkout-host-fixture.ts";

it("replaces a stale shopper cookie when adding an item", async () => {
  const old = `tancommerce-shopper=${"A".repeat(43)}.${Math.floor(Date.now() / 1000)}.${"A".repeat(43)}`;
  const response = await addToCart(
    new Request(`${origin}/checkout/cart`, {
      method: "POST",
      headers: { origin, cookie: `other=value; ${old}` },
      body: new URLSearchParams({ variantId: "sand" }),
    }),
  );
  expect(response.status).toBe(303);
  const renewed = response.headers.get("set-cookie")?.split(";")[0];
  expect(renewed).toBeTruthy();
  const quote = await cmsOperation("tancommerceGetCheckoutQuote", {}, renewed ?? "");
  expect(quote.status).toBe(200);
});
