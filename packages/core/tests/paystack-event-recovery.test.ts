import { createHmac } from "node:crypto";
import { commitDocument, getAs, getStorage, listAs } from "@tanstack/cms-core/server";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { expect, it, vi } from "vite-plus/test";
import {
  createPaystackHostedClient,
  createPaystackPaymentProvider,
} from "../../paystack/src/index.ts";
import { ingestProviderEvent } from "../src/index.ts";
import { createScopedPaymentProviderRegistry } from "../src/payment-provider/registry.ts";
import { startProviderCheckout } from "../src/provider-checkout-start.ts";
import { processProviderPaymentEvent } from "../src/provider-payment-recovery.ts";
import { claimProviderEvent } from "../src/provider-event-work.ts";
import { reconcileProviderCheckout } from "../src/provider-checkout-settlement.ts";
import { confirmShopper, context, owner, setItem } from "./checkout-fixture.ts";

async function setup() {
  await setItem(owner, "sand", 1);
  const attempt = await confirmShopper(owner);
  const scope = { marketplace: "shop", account: "merchant", environment: "test" } as const;
  const secret = "whsec_fixture";
  let amount = 2300;
  const client = createPaystackHostedClient({
    scope,
    apiKey: "sk_test_fixture",
    allowedCallbackOrigins: ["https://shop.example"],
    fetch: vi.fn(async (value: string | Request | URL) => {
      const url = new URL(
        typeof value === "string" ? value : "url" in value ? value.url : value.href,
      );
      return url.pathname.endsWith("/initialize")
        ? Response.json({
            status: true,
            data: {
              reference: `tc-${attempt.id}`,
              authorization_url: "https://checkout.paystack.com/session",
              access_code: "session",
            },
          })
        : Response.json({
            status: true,
            data: {
              id: 123,
              status: "success",
              reference: `tc-${attempt.id}`,
              amount,
              currency: "USD",
              domain: "test",
            },
          });
    }),
  });
  const registry = createScopedPaymentProviderRegistry();
  const base = createPaystackPaymentProvider(scope, { scheme: "current" });
  registry.register(scope, {
    ...base,
    capabilities: { hostedCheckout: true },
    checkoutSupport: { currencies: ["USD"], paymentMethods: [], features: [] },
    initHostedCheckout: client.initialize,
  });
  const options = {
    registry,
    scope,
    providerId: "paystack",
    requirements: { style: "hosted" as const, currency: "USD", paymentMethods: [], features: [] },
    successUrl: "https://shop.example/return",
    cancelUrl: "https://shop.example/cancel",
  };
  const rawBody = JSON.stringify({
    event: "charge.success",
    data: { reference: `tc-${attempt.id}`, status: "success" },
  });
  const time = Math.floor(Date.now() / 1000);
  const signatureHeader = `t=${time},v1=whk_fixture:${createHmac("sha512", secret).update(`${time}.${rawBody}`).digest("hex")}`;
  const event = await ingestProviderEvent({
    registry,
    scope,
    providerId: "paystack",
    rawBody,
    signatureHeader,
    secret,
  });
  if (event.status !== "recorded") {
    throw new Error("Event not recorded");
  }
  return {
    attempt,
    scope,
    client,
    options,
    event,
    registry,
    rawBody,
    signatureHeader,
    secret,
    setAmount: (value: number) => {
      amount = value;
    },
  };
}

it("retries an early signed event and settles once after the provider attempt is recorded", async () => {
  const fixture = await setup();
  const input = {
    eventId: fixture.event.eventId,
    scope: fixture.scope,
    providerId: "paystack",
    eventTypes: ["charge.success"],
    verify: fixture.client.verify,
    retryAfterMs: 0,
  };
  expect(await processProviderPaymentEvent(input)).toBe("retry");
  expect(await getAs(context, { collection: "order", id: fixture.attempt.id })).toBeNull();
  await startProviderCheckout(
    "tancommerce",
    "shopper:first",
    fixture.attempt.id,
    fixture.options,
    "buyer@example.com",
  );
  expect(await processProviderPaymentEvent(input)).toBe("processed");
  expect(await processProviderPaymentEvent(input)).toBe("processed");
  expect((await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory).toBe(
    3,
  );
  expect(
    (await getAs(context, { collection: "order", id: fixture.attempt.id }))?.doc.paymentStatus,
  ).toBe("paid");
  const settledEvent = await getAs(context, {
    collection: "provider_event",
    id: fixture.event.eventId,
  });
  expect(settledEvent?.doc.effectCheckpoints).toMatchObject({
    paymentSettlement: {
      state: "completed",
      targetId: fixture.attempt.id,
    },
  });
  const audit = await listAs(context, { collection: "marketplace_audit" });
  expect(audit.items).toHaveLength(1);
  expect(audit.items[0]?.doc.event).toMatchObject({
    action: "marketplace.payment.settled",
    outcome: "success",
    targetType: "order",
    targetId: fixture.attempt.id,
  });
  expect(
    await ingestProviderEvent({
      registry: fixture.registry,
      scope: fixture.scope,
      providerId: "paystack",
      rawBody: fixture.rawBody,
      signatureHeader: fixture.signatureHeader,
      secret: fixture.secret,
    }),
  ).toMatchObject({ status: "recorded", duplicate: true });
}, 20_000);

it("does not process mismatched provider evidence", async () => {
  const fixture = await setup();
  await startProviderCheckout(
    "tancommerce",
    "shopper:first",
    fixture.attempt.id,
    fixture.options,
    "buyer@example.com",
  );
  fixture.setAmount(1);
  expect(
    await processProviderPaymentEvent({
      eventId: fixture.event.eventId,
      scope: fixture.scope,
      providerId: "paystack",
      eventTypes: ["charge.success"],
      verify: fixture.client.verify,
      retryAfterMs: 0,
    }),
  ).toBe("retry");
  expect(await getAs(context, { collection: "order", id: fixture.attempt.id })).toBeNull();
  expect((await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory).toBe(
    4,
  );
}, 20_000);

it("rechecks the signed event reference inside the payment transaction", async () => {
  const fixture = await setup();
  await startProviderCheckout(
    "tancommerce",
    "shopper:first",
    fixture.attempt.id,
    fixture.options,
    "buyer@example.com",
  );
  const verify: typeof fixture.client.verify = async (input) => {
    const evidence = await fixture.client.verify(input);
    const event = await getAs(context, { collection: "provider_event", id: fixture.event.eventId });
    if (!event) {
      throw new Error("Missing event");
    }
    await commitDocument(
      "provider_event",
      fixture.event.eventId,
      { ...event.doc, reference: "other-reference" },
      { ctx: context },
    );
    return evidence;
  };
  expect(
    await processProviderPaymentEvent({
      eventId: fixture.event.eventId,
      scope: fixture.scope,
      providerId: "paystack",
      eventTypes: ["charge.success"],
      verify,
      retryAfterMs: 0,
    }),
  ).toBe("retry");
  expect(await getAs(context, { collection: "order", id: fixture.attempt.id })).toBeNull();
  expect((await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory).toBe(
    4,
  );
}, 20_000);

it("fences an expired worker before payment effects and allows a later recovery", async () => {
  const fixture = await setup();
  await startProviderCheckout(
    "tancommerce",
    "shopper:first",
    fixture.attempt.id,
    fixture.options,
    "buyer@example.com",
  );
  const clock = vi.spyOn(Date, "now");
  const verify: typeof fixture.client.verify = async (input) => {
    const result = await fixture.client.verify(input);
    clock.mockReturnValue(Date.now() + 1001);
    return result;
  };
  const input = {
    eventId: fixture.event.eventId,
    scope: fixture.scope,
    providerId: "paystack",
    eventTypes: ["charge.success"],
    verify,
    retryAfterMs: 0,
    leaseMs: 1000,
  };
  try {
    expect(await processProviderPaymentEvent(input)).toBe("lease_lost");
    expect(await getAs(context, { collection: "order", id: fixture.attempt.id })).toBeNull();
    expect(await processProviderPaymentEvent({ ...input, verify: fixture.client.verify })).toBe(
      "processed",
    );
    expect(
      (await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory,
    ).toBe(3);
  } finally {
    clock.mockRestore();
  }
}, 20_000);

it("recovers after settlement commits but before event completion", async () => {
  const fixture = await setup();
  await startProviderCheckout(
    "tancommerce",
    "shopper:first",
    fixture.attempt.id,
    fixture.options,
    "buyer@example.com",
  );
  const identity = { eventId: fixture.event.eventId, scope: fixture.scope, providerId: "paystack" };
  const claim = await claimProviderEvent({ ...identity, leaseMs: 1000 });
  if (claim.status !== "claimed" || !claim.event.reference) {
    throw new Error("Missing claim");
  }
  expect(
    await reconcileProviderCheckout({
      checkoutId: fixture.attempt.id,
      providerId: "paystack",
      scope: fixture.scope,
      verify: fixture.client.verify,
      eventClaim: {
        ...identity,
        token: claim.token,
        deliveryId: claim.event.deliveryId,
        eventType: claim.event.eventType,
        reference: claim.event.reference,
        bodyDigest: claim.event.bodyDigest,
      },
    }),
  ).toBe("paid");
  expect(
    (await getAs(context, { collection: "provider_event", id: fixture.event.eventId }))?.doc
      .effectCheckpoints,
  ).toMatchObject({
    paymentSettlement: { state: "completed", targetId: fixture.attempt.id },
  });
  expect((await listAs(context, { collection: "marketplace_audit" })).items).toHaveLength(1);
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 1001);
  try {
    expect(
      await processProviderPaymentEvent({
        ...identity,
        eventTypes: ["charge.success"],
        verify: fixture.client.verify,
        retryAfterMs: 0,
      }),
    ).toBe("processed");
    expect(
      (await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory,
    ).toBe(3);
  } finally {
    clock.mockRestore();
  }
}, 20_000);

it.skipIf(!process.env.TANCOMMERCE_TEST_POSTGRES_URL)(
  "settles duplicate provider work once across overlapping PostgreSQL transactions",
  async () => {
    const fixture = await setup();
    await startProviderCheckout(
      "tancommerce",
      "shopper:first",
      fixture.attempt.id,
      fixture.options,
      "buyer@example.com",
    );
    const input = {
      eventId: fixture.event.eventId,
      scope: fixture.scope,
      providerId: "paystack",
      eventTypes: ["charge.success"],
      verify: fixture.client.verify,
      retryAfterMs: 0,
    };
    const storage = await getStorage();
    const transaction = storage.transaction.bind(storage);
    const transactions = new Set<StorageOps>();
    let release: (() => void) | undefined;
    const overlapping = new Promise<void>((resolve) => {
      release = resolve;
    });
    storage.transaction = (run) =>
      transaction(async (tx) => {
        if (transactions.size < 2) {
          transactions.add(tx);
          if (transactions.size === 2) {
            release?.();
          }
          await overlapping;
        }
        return run(tx);
      });
    try {
      const statuses = await Promise.all([
        processProviderPaymentEvent(input),
        processProviderPaymentEvent(input),
      ]);
      expect(transactions.size).toBe(2);
      expect(statuses).toContain("processed");
      expect(statuses.every((status) => status === "processed" || status === "busy")).toBe(true);
      expect((await listAs(context, { collection: "order" })).items).toHaveLength(1);
      expect(
        (await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory,
      ).toBe(3);
      expect(await processProviderPaymentEvent(input)).toBe("processed");
    } finally {
      storage.transaction = transaction;
    }
  },
  30_000,
);
