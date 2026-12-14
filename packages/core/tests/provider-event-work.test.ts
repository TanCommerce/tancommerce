import { createHmac } from "node:crypto";
import { commitDocument, getAs } from "@tanstack/cms-core/server";
import { expect, it, vi } from "vite-plus/test";
import { ingestProviderEvent } from "../src/index.ts";
import { createScopedPaymentProviderRegistry } from "../src/payment-provider/registry.ts";
import {
  claimProviderEvent,
  finishProviderEvent,
  listProviderEventWork,
} from "../src/provider-event-work.ts";
import { context } from "./checkout-fixture.ts";

const scope = { marketplace: "market", account: "account", environment: "test" } as const;
const secret = "fixture-secret";
const body = '{"id":"event-1","type":"charge.success","reference":"ref-1"}';
const signature = createHmac("sha256", secret).update(body).digest("hex");

async function recorded() {
  const registry = createScopedPaymentProviderRegistry();
  registry.register(scope, {
    id: "fixture",
    label: "Fixture",
    scope,
    capabilities: {},
    async verifyWebhook(input) {
      return input.signatureHeader === signature
        ? { id: "event-1", type: "charge.success", reference: "ref-1", data: {} }
        : null;
    },
  });
  const result = await ingestProviderEvent({
    registry,
    scope,
    providerId: "fixture",
    rawBody: body,
    signatureHeader: signature,
    secret,
  });
  if (result.status !== "recorded") {
    throw new Error("Event not recorded");
  }
  return { eventId: result.eventId, scope, providerId: "fixture" };
}

it("claims a scoped event once and persists an explicit retry before it can be reclaimed", async () => {
  const input = await recorded();
  expect((await listProviderEventWork({ scope, providerId: "fixture" })).items).toMatchObject([
    { eventId: input.eventId, status: "recorded" },
  ]);
  expect(
    (await listProviderEventWork({ scope: { ...scope, account: "other" }, providerId: "fixture" }))
      .items,
  ).toEqual([]);
  const results = await Promise.all([claimProviderEvent(input), claimProviderEvent(input)]);
  const claimed = results.find((result) => result.status === "claimed");
  expect(claimed?.status).toBe("claimed");
  expect(results.filter((result) => result.status === "busy")).toHaveLength(1);
  if (!claimed || claimed.status !== "claimed") {
    throw new Error("Missing claim");
  }
  expect(claimed.event).toMatchObject({
    deliveryId: "event-1",
    reference: "ref-1",
    eventType: "charge.success",
  });
  expect(
    await finishProviderEvent({
      ...input,
      token: claimed.token,
      outcome: "retry",
      retryAfterMs: 1000,
    }),
  ).toBe(true);
  expect((await claimProviderEvent(input)).status).toBe("deferred");
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 1001);
  try {
    expect((await claimProviderEvent(input)).status).toBe("claimed");
  } finally {
    clock.mockRestore();
  }
}, 20_000);

it("refuses a recovery record whose identity was altered", async () => {
  const input = await recorded();
  const row = await getAs(context, { collection: "provider_event", id: input.eventId });
  if (!row) {
    throw new Error("Missing event");
  }
  await commitDocument(
    "provider_event",
    input.eventId,
    { ...row.doc, deliveryId: "other-event" },
    { ctx: context },
  );
  await expect(claimProviderEvent(input)).rejects.toThrow("recovery state is invalid");
  await expect(listProviderEventWork({ scope, providerId: "fixture" })).rejects.toThrow(
    "recovery state is invalid",
  );
}, 20_000);

it("fences expired claims, keeps account scope isolated and makes completion durable", async () => {
  const input = await recorded();
  expect(
    (await claimProviderEvent({ ...input, scope: { ...scope, account: "other" } })).status,
  ).toBe("not_found");
  const first = await claimProviderEvent({ ...input, leaseMs: 1000 });
  if (first.status !== "claimed") {
    throw new Error("Missing claim");
  }
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 1001);
  try {
    const second = await claimProviderEvent(input);
    if (second.status !== "claimed") {
      throw new Error("Missing replacement claim");
    }
    expect(await finishProviderEvent({ ...input, token: first.token, outcome: "processed" })).toBe(
      false,
    );
    expect(await finishProviderEvent({ ...input, token: second.token, outcome: "processed" })).toBe(
      true,
    );
    expect((await claimProviderEvent(input)).status).toBe("processed");
    expect((await listProviderEventWork({ scope, providerId: "fixture" })).items).toEqual([]);
  } finally {
    clock.mockRestore();
  }
}, 20_000);
