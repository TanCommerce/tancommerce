import { expect, it } from "vite-plus/test";
import { createCmsApiHandler } from "@tanstack/cms-api/http";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { addToCart } from "../src/checkout-host.ts";
import { cmsOperation, createCart, origin } from "./checkout-host-fixture.ts";

it("adds an item through a proxy using the public storefront origin", async () => {
  const response = await addToCart(
    new Request("http://container/checkout/cart", {
      method: "POST",
      headers: { origin },
      body: new URLSearchParams({ variantId: "sand" }),
    }),
  );
  expect(response.status).toBe(303);
  expect(response.headers.get("set-cookie")).toContain("; Secure");
}, 30_000);

it("allows the public origin to reach CMS checkout operations behind the proxy", async () => {
  const cookie = await createCart();
  const quote = z
    .object({ result: z.object({ version: z.string() }) })
    .parse(await (await cmsOperation("tancommerceGetCheckoutQuote", {}, cookie)).json());
  const response = await createCmsApiHandler()(
    new Request("http://container/api/cms/v1/ops/tancommerceConfirmCheckout", {
      method: "POST",
      headers: { origin, cookie, "content-type": "application/json" },
      body: JSON.stringify({ quoteVersion: quote.result.version, requestId: randomUUID() }),
    }),
  );
  expect(response.status).toBe(200);
  const rejected = await createCmsApiHandler()(
    new Request("http://container/api/cms/v1/ops/tancommerceConfirmCheckout", {
      method: "POST",
      headers: { origin: "https://untrusted.example", cookie, "content-type": "application/json" },
      body: JSON.stringify({ quoteVersion: quote.result.version, requestId: randomUUID() }),
    }),
  );
  expect(rejected.status).toBe(403);
}, 30_000);
