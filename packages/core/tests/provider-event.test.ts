import { createHmac } from "node:crypto";
import { listAs } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { z } from "zod";
import { ingestProviderEvent } from "../src/index.ts";
import { createScopedPaymentProviderRegistry } from "../src/payment-provider/registry.ts";
import { context, op, owner, otherShopper, staff } from "./checkout-fixture.ts";

const scope = { marketplace: "market-a", account: "account-a", environment: "test" } as const;
const secret = "fixture-signing-secret";
const body = JSON.stringify({
  id: "evt_123",
  type: "charge.success",
  reference: "ref_123",
  private: "sensitive-fixture",
});
const signature = createHmac("sha256", secret).update(body).digest("hex");
const provider = {
  id: "fixture",
  label: "Fixture",
  scope,
  capabilities: {},
  async verifyWebhook(input: {
    rawBody: string | ArrayBuffer | Uint8Array;
    signatureHeader: string | null;
    secret: string;
  }) {
    const text =
      typeof input.rawBody === "string" ? input.rawBody : new TextDecoder().decode(input.rawBody);
    if (input.signatureHeader !== createHmac("sha256", input.secret).update(text).digest("hex")) {
      return null;
    }
    const event = z
      .object({ id: z.string(), type: z.string(), reference: z.string() })
      .parse(JSON.parse(text));
    return { ...event, data: { private: "sensitive-fixture" } };
  },
};

it("persists a verified scoped provider event once without retaining secrets or raw data", async () => {
  const registry = createScopedPaymentProviderRegistry();
  registry.register(scope, provider);
  const input = {
    registry,
    providerId: provider.id,
    scope,
    rawBody: body,
    signatureHeader: signature,
    secret,
  };
  const first = await ingestProviderEvent(input);
  const replay = await ingestProviderEvent(input);
  expect(first).toMatchObject({ status: "recorded", duplicate: false });
  expect(replay).toEqual({ ...first, duplicate: true });
  const events = await listAs(context, { collection: "provider_event" });
  expect(events.items).toHaveLength(1);
  expect(events.items[0]?.doc).toMatchObject({
    published: false,
    provider: "fixture",
    marketplace: "market-a",
    account: "account-a",
    environment: "test",
    deliveryId: "evt_123",
    eventType: "charge.success",
    reference: "ref_123",
    processingState: "recorded",
  });
  expect(JSON.stringify(events.items[0]?.doc)).not.toContain(secret);
  expect(JSON.stringify(events.items[0]?.doc)).not.toContain("sensitive-fixture");
  for (const token of [undefined, owner, otherShopper, staff]) {
    const read = await op("get", {
      token,
      input: { collection: "provider_event", id: events.items[0]?.id },
    });
    expect(await read.json()).toEqual({ result: null });
  }
}, 20_000);

it("rejects invalid signatures and oversized bodies without recording them", async () => {
  const registry = createScopedPaymentProviderRegistry();
  registry.register(scope, provider);
  const input = {
    registry,
    providerId: provider.id,
    scope,
    rawBody: body,
    signatureHeader: "wrong",
    secret,
  };
  expect(await ingestProviderEvent(input)).toEqual({ status: "invalid" });
  expect(await ingestProviderEvent({ ...input, rawBody: "x".repeat(1024 * 1024 + 1) })).toEqual({
    status: "too_large",
  });
  expect((await listAs(context, { collection: "provider_event" })).items).toHaveLength(0);
});

it("rejects changed deliveries and isolates identical IDs across configured scopes", async () => {
  const registry = createScopedPaymentProviderRegistry();
  registry.register(scope, provider);
  const input = {
    registry,
    providerId: provider.id,
    scope,
    rawBody: body,
    signatureHeader: signature,
    secret,
  };
  const first = await ingestProviderEvent(input);
  const changed = body.replace("sensitive-fixture", "different-data");
  await expect(
    ingestProviderEvent({
      ...input,
      rawBody: changed,
      signatureHeader: createHmac("sha256", secret).update(changed).digest("hex"),
    }),
  ).rejects.toThrow("conflicts");
  const otherScope = { ...scope, account: "account-b" };
  registry.register(otherScope, { ...provider, scope: otherScope });
  const second = await ingestProviderEvent({ ...input, scope: otherScope });
  expect(second.status).toBe("recorded");
  expect(second).not.toEqual(first);
  await expect(
    ingestProviderEvent({ ...input, scope: { ...scope, environment: "live" } }),
  ).rejects.toThrow("not configured");
  expect((await listAs(context, { collection: "provider_event" })).items).toHaveLength(2);
});

it("serializes concurrent duplicate deliveries", async () => {
  const registry = createScopedPaymentProviderRegistry();
  registry.register(scope, provider);
  const input = {
    registry,
    providerId: provider.id,
    scope,
    rawBody: body,
    signatureHeader: signature,
    secret,
  };
  const results = await Promise.all([ingestProviderEvent(input), ingestProviderEvent(input)]);
  expect(results.filter((result) => result.status === "recorded" && result.duplicate)).toHaveLength(
    1,
  );
  expect((await listAs(context, { collection: "provider_event" })).items).toHaveLength(1);
});

it("keeps the configured scope stable while signature verification is pending", async () => {
  const mutableScope = {
    marketplace: "market-a",
    account: "account-a",
    environment: "test" as const,
  };
  const registry = createScopedPaymentProviderRegistry();
  registry.register(mutableScope, {
    ...provider,
    scope: { ...mutableScope },
    async verifyWebhook(input) {
      mutableScope.account = "account-b";
      return provider.verifyWebhook(input);
    },
  });
  await ingestProviderEvent({
    registry,
    providerId: provider.id,
    scope: mutableScope,
    rawBody: body,
    signatureHeader: signature,
    secret,
  });
  const events = await listAs(context, { collection: "provider_event" });
  expect(events.items[0]?.doc.account).toBe("account-a");
});

it("sanitizes verifier errors and never records malformed verified identities", async () => {
  const registry = createScopedPaymentProviderRegistry();
  registry.register(scope, {
    ...provider,
    async verifyWebhook() {
      throw new Error(secret);
    },
  });
  const input = {
    registry,
    providerId: provider.id,
    scope,
    rawBody: body,
    signatureHeader: signature,
    secret,
  };
  await expect(ingestProviderEvent(input)).rejects.toThrow("Provider event verification failed");
  await expect(ingestProviderEvent(input)).rejects.not.toThrow(secret);
  const malformedRegistry = createScopedPaymentProviderRegistry();
  malformedRegistry.register(scope, {
    ...provider,
    async verifyWebhook() {
      return { id: "", type: "charge.success", data: {} };
    },
  });
  await expect(ingestProviderEvent({ ...input, registry: malformedRegistry })).rejects.toThrow(
    "identity is invalid",
  );
  expect((await listAs(context, { collection: "provider_event" })).items).toHaveLength(0);
});
