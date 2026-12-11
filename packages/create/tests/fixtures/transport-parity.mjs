import assert from "node:assert/strict";
import { createCmsClient, CmsApiError } from "@tanstack/cms-client";
import { z } from "zod";
import { checkoutCommand, CheckoutRequestError } from "../src/checkout-client.ts";

export async function verifyTransportParity(origin, owner, guest, variantId) {
  const nativeFetch = globalThis.fetch;
  function withIdentity(cookie) {
    return (input, init) => {
      const url = new URL(input, origin);
      const headers = new Headers(init?.headers);
      headers.set("origin", origin);
      headers.set("cookie", cookie);
      return nativeFetch(url, { ...init, headers });
    };
  }
  async function compare(name, input, cookie, schema) {
    const client = createCmsClient({ baseUrl: origin, fetch: withIdentity(cookie) });
    let typed;
    try {
      typed = { result: await client.call(name, input) };
    } catch (error) {
      assert.ok(error instanceof CmsApiError);
      typed = { message: error.message, reason: error.details?.reason };
    }
    const original = globalThis.fetch;
    globalThis.fetch = withIdentity(cookie);
    let storefront;
    try {
      storefront = { result: await checkoutCommand(name, input, schema) };
    } catch (error) {
      assert.ok(error instanceof CheckoutRequestError);
      storefront = { message: error.message, reason: error.reason };
    } finally {
      globalThis.fetch = original;
    }
    assert.deepEqual(storefront, typed, `${name} must agree across both clients`);
    return typed;
  }

  const cart = z.object({ items: z.array(z.unknown()), currency: z.string().nullable() });
  const before = await compare("tancommerceGetCart", {}, owner, cart);
  assert.equal(before.result.items.length, 1);
  const changed = await compare("tancommerceSetCartItem", { variantId, quantity: 2 }, owner, cart);
  assert.equal(changed.result.items[0].quantity, 2);
  const invalid = await compare("tancommerceSetCartItem", { variantId, quantity: -1 }, owner, cart);
  assert.ok(invalid.message, "Invalid input must be rejected consistently");
  const anonymous = await compare("tancommerceGetCart", {}, guest, cart);
  assert.ok(anonymous.message, "Anonymous access must be rejected consistently");
  const denied = await compare(
    "tancommerceListCheckoutRecovery",
    { kind: "payment" },
    owner,
    z.unknown(),
  );
  assert.ok(denied.message, "Shopper access to staff recovery must be rejected consistently");
  const restored = await compare("tancommerceSetCartItem", { variantId, quantity: 1 }, owner, cart);
  assert.equal(restored.result.items[0].quantity, 1);
}
