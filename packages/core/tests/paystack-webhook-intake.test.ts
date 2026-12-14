import { createHmac } from "node:crypto";
import { listAs } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { createPaystackPaymentProvider } from "../../paystack/src/index.ts";
import { ingestProviderEvent } from "../src/index.ts";
import { createScopedPaymentProviderRegistry } from "../src/payment-provider/registry.ts";
import { context } from "./checkout-fixture.ts";

it("deduplicates re-signed Paystack deliveries without collapsing distinct updates", async () => {
  const scope = { marketplace: "market", account: "account", environment: "test" } as const;
  const registry = createScopedPaymentProviderRegistry();
  registry.register(scope, createPaystackPaymentProvider(scope, { scheme: "current" }));
  const secret = "whsec_fixture";
  const body =
    '{"event":"charge.success","data":{"id":7,"reference":"ref_123","status":"success"}}';
  const deliver = (rawBody: string, timestamp: number) =>
    ingestProviderEvent({
      registry,
      scope,
      providerId: "paystack",
      secret,
      rawBody,
      signatureHeader: `t=${timestamp},v1=whk_fixture:${createHmac("sha512", secret).update(`${timestamp}.${rawBody}`).digest("hex")}`,
    });
  const timestamp = Math.floor(Date.now() / 1000);
  expect(await deliver(body, timestamp)).toMatchObject({ status: "recorded", duplicate: false });
  expect(await deliver(body, timestamp - 1)).toMatchObject({ status: "recorded", duplicate: true });
  expect(await deliver(body.replace('success"}}', 'pending"}}'), timestamp)).toMatchObject({
    status: "recorded",
    duplicate: false,
  });
  const records = (await listAs(context, { collection: "provider_event" })).items;
  expect(records).toHaveLength(2);
  expect(JSON.stringify(records)).not.toContain(secret);
}, 20_000);
