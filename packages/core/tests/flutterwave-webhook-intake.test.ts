import { listAs } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { ingestProviderEvent } from "../src/index.ts";
import { createScopedPaymentProviderRegistry } from "../src/payment-provider/registry.ts";
import { context } from "./checkout-fixture.ts";
import { createFlutterwavePaymentProvider } from "../../flutterwave/src/index.ts";

it("records an authenticated v4 delivery once and rejects a tampered replay", async () => {
  const scope = { marketplace: "market", account: "account", environment: "test" } as const;
  const registry = createScopedPaymentProviderRegistry();
  registry.register(scope, createFlutterwavePaymentProvider(scope));
  const input = {
    scope,
    registry,
    providerId: "flutterwave",
    secret: "test-secret",
    rawBody:
      '{"id":"wbk_123","type":"charge.completed","data":{"id":"chg_123","reference":"ref_123","status":"succeeded"}}',
    signatureHeader: "o0Me+YeUXelVzPlDr7YlhRsogt+MfUZtwwwARUwDES0=",
  };
  expect(await ingestProviderEvent(input)).toMatchObject({ status: "recorded", duplicate: false });
  expect(await ingestProviderEvent(input)).toMatchObject({ status: "recorded", duplicate: true });
  expect(await ingestProviderEvent({ ...input, rawBody: input.rawBody + " " })).toEqual({
    status: "invalid",
  });
  const records = (await listAs(context, { collection: "provider_event" })).items;
  expect(records).toHaveLength(1);
  expect(records[0]?.doc).toMatchObject({
    provider: "flutterwave",
    deliveryId: "wbk_123",
    reference: "ref_123",
  });
  expect(JSON.stringify(records[0]?.doc)).not.toContain(input.secret);
  expect(JSON.stringify(records[0]?.doc)).not.toContain("chg_123");
}, 20_000);
