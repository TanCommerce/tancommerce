import { randomUUID } from "node:crypto";
import { createCmsApiHandler } from "@tanstack/cms-api/http";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { closeStore, commitDocument, getAs, systemContext } from "@tanstack/cms-core/server";
import { createPostgresStorage } from "@tanstack/cms-store-postgres";
import { createPglitePool } from "@tanstack/cms-store-postgres/pglite";
import { expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import { createPaystackHostedProvider } from "../../paystack/src/index.ts";
import { createTancommerceDefinition, tancommerce } from "../src/index.ts";
import { createScopedPaymentProviderRegistry } from "../src/payment-provider/registry.ts";

async function call(name: string, input: Record<string, string | number>, method: "GET" | "POST") {
  const url = new URL(`/api/cms/v1/ops/${name}`, "https://store.example");
  if (method === "GET") {
    url.searchParams.set("input", JSON.stringify(input));
  }
  const options: RequestInit = {
    method,
    headers: {
      cookie: "shopper=one",
      origin: "https://store.example",
      "content-type": "application/json",
    },
  };
  if (method === "POST") {
    options.body = JSON.stringify(input);
  }
  return createCmsApiHandler()(new Request(url, options));
}

it("starts and verifies a Paystack checkout through owner-scoped CMS operations", async () => {
  const scope = { marketplace: "store", account: "fixture-merchant", environment: "test" } as const;
  const initializationBodies: Array<{ reference: string; amount: string; currency: string }> = [];
  const fetcher = vi.fn<typeof fetch>(async (value, init) => {
    const url = new URL(String(value));
    if (url.pathname.endsWith("/initialize")) {
      const body = z
        .object({ reference: z.string(), amount: z.string(), currency: z.string() })
        .parse(JSON.parse(String(init?.body)));
      initializationBodies.push(body);
      return Response.json({
        status: true,
        data: {
          reference: body.reference,
          authorization_url: "https://checkout.paystack.com/fixture",
          access_code: "session-123",
        },
      });
    }
    return Response.json({
      status: true,
      data: {
        id: 123,
        reference: decodeURIComponent(url.pathname.split("/").at(-1) ?? ""),
        amount: 1000,
        currency: "USD",
        status: "success",
        domain: "test",
      },
    });
  });
  const accountCheck = vi.fn(async () => true);
  const client = createPaystackHostedProvider({
    scope,
    apiKey: "sk_test_fixture",
    allowedCallbackOrigins: ["https://store.example"],
    fetch: fetcher,
    webhook: { scheme: "current" },
    verifiedCurrencies: ["USD"],
    assertAccount: accountCheck,
  });
  const registry = createScopedPaymentProviderRegistry();
  registry.register(scope, client.provider);
  const definition = createTancommerceDefinition({ cart: true });
  const pool = createPglitePool();
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    storage: createPostgresStorage({ pool }),
    events: { dispatch: "manual" },
    plugins: [
      tancommerce({
        definition,
        resolveCartOwner: (request) =>
          request.headers.get("cookie") === "shopper=one" ? "shopper-one" : null,
        providerCheckout: {
          registry,
          scope,
          providerId: "paystack",
          requirements: { style: "hosted", currency: "USD", paymentMethods: [], features: [] },
          successUrl: "https://store.example/return",
          cancelUrl: "https://store.example/cancel",
          verify: client.verify,
        },
      }),
    ],
  });
  try {
    await commitDocument("product", "product", { title: "Product", published: true });
    await commitDocument("product_variant", "a", {
      product: "product",
      sku: "A",
      priceCents: 1000,
      currency: "USD",
      inventory: 5,
      published: true,
    });
    expect(
      (await call("tancommerceSetCartItem", { variantId: "a", quantity: 1 }, "POST")).status,
    ).toBe(200);
    const quote = z
      .object({ result: z.object({ version: z.string() }) })
      .parse(await (await call("tancommerceGetCheckoutQuote", {}, "GET")).json()).result;
    const confirmation = await call(
      "tancommerceConfirmCheckout",
      { quoteVersion: quote.version, requestId: randomUUID() },
      "POST",
    );
    const checkoutId = z
      .object({ result: z.object({ id: z.string() }) })
      .parse(await confirmation.json()).result.id;
    const started = await call(
      "tancommerceStartProviderCheckout",
      { checkoutId, customerEmail: "buyer@example.com" },
      "POST",
    );
    expect(await started.json()).toMatchObject({
      result: { status: "ready", url: "https://checkout.paystack.com/fixture" },
    });
    expect(initializationBodies).toHaveLength(1);
    expect(initializationBodies[0]).toMatchObject({ amount: "1000", currency: "USD" });
    const paid = await call("tancommerceReconcileProviderCheckout", { checkoutId }, "POST");
    expect(await paid.json()).toMatchObject({ result: { status: "paid" } });
    const order = await getAs(systemContext("inspect synthetic Paystack order"), {
      collection: "order",
      id: checkoutId,
    });
    expect(order?.doc).toMatchObject({
      amount: 1000,
      currency: "USD",
      paymentStatus: "paid",
      providerPaymentIdentity: { provider: "paystack", paymentId: "123" },
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(accountCheck).toHaveBeenCalledTimes(2);
  } finally {
    await closeStore();
    await pool.end();
  }
}, 20_000);
