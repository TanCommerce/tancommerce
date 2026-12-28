import { randomBytes } from "node:crypto";
import { expect, it } from "vite-plus/test";
import { setCartItem } from "../src/cart-store.ts";
import { getCheckoutQuote } from "../src/checkout-quote.ts";
import { projectUcpCheckoutHandoff } from "../src/ucp-checkout-handoff.ts";
import {
  cancelUcpCheckoutSession,
  createUcpCheckoutSession,
  getUcpCheckoutSession,
} from "../src/ucp-checkout-session.ts";
import { createUcpHandoffToken, verifyUcpHandoffToken } from "../src/ucp-handoff-token.ts";
import { origin, owner, setItem } from "./checkout-fixture.ts";

it("composes an owner-bound store handoff from a persisted CMS cart", async () => {
  const request = new Request(origin);
  const binding = { store: "store-a", cartName: "tancommerce", owner: "shopper:first" };
  await setItem(owner, "sand", 1);
  const session = await createUcpCheckoutSession(
    binding,
    new Date(Date.now() + 60_000).toISOString(),
    { request },
  );
  const secret = randomBytes(32);
  const tokenBinding = { store: binding.store, owner: binding.owner, origin };
  const token = createUcpHandoffToken(tokenBinding, session.id, secret);
  await setItem(owner, "sand", 2);

  expect(
    verifyUcpHandoffToken({ ...tokenBinding, owner: "shopper:other" }, token.token, secret),
  ).toBeNull();
  const redeemed = verifyUcpHandoffToken(tokenBinding, token.token, secret);
  expect(redeemed?.checkoutId).toBe(session.id);
  if (!redeemed) {
    throw new Error("Handoff token was rejected.");
  }
  const authorized = await getUcpCheckoutSession(binding, redeemed.checkoutId);
  if (!authorized) {
    throw new Error("Checkout session was rejected.");
  }

  // The host uses a separate private cart for the captured checkout selection.
  const checkoutCartName = "ucp-checkout-" + authorized.id;
  for (const item of authorized.items) {
    await setCartItem(
      checkoutCartName,
      binding.owner,
      item.variantId,
      item.quantity,
      request,
      undefined,
      item.attributeTermIds,
    );
  }
  const quote = await getCheckoutQuote(checkoutCartName, binding.owner, { request });
  const continueUrl = new URL("/checkout", origin);
  continueUrl.searchParams.set("handoff", token.token);
  const handoff = projectUcpCheckoutHandoff({
    id: authorized.id,
    quote,
    titles: { sand: "Sand" },
    storeOrigin: origin,
    continueUrl: continueUrl.href,
    links: [
      { type: "privacy_policy", url: origin + "/privacy" },
      { type: "terms_of_service", url: origin + "/terms" },
    ],
    expiresAt: authorized.expiresAt,
  });
  expect(handoff).toMatchObject({
    status: "projected",
    checkout: {
      id: session.id,
      status: "requires_escalation",
      line_items: [{ quantity: 1, item: { price: 2300 } }],
      totals: [
        { type: "subtotal", amount: 2300 },
        { type: "total", amount: 2300 },
      ],
    },
  });
  await cancelUcpCheckoutSession(binding, session.id);
  expect(await getUcpCheckoutSession(binding, redeemed.checkoutId)).toBeNull();
}, 30_000);
