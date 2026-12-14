import { createHmac } from "node:crypto";
import { commitDocument, getStorage, listAs } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { createPaystackPaymentProvider } from "../../paystack/src/index.ts";
import { ingestProviderEvent } from "../src/index.ts";
import { createScopedPaymentProviderRegistry } from "../src/payment-provider/registry.ts";
import { checkProviderEventClaim, claimProviderEvent } from "../src/provider-event-work.ts";
import { context, op, owner, staff } from "./checkout-fixture.ts";

it("persists only signed dispute correlation and binds recovery claims to it", async () => {
  const scope = { marketplace: "market-a", account: "100043", environment: "test" } as const;
  const registry = createScopedPaymentProviderRegistry();
  registry.register(scope, createPaystackPaymentProvider(scope, { scheme: "legacy" }));
  const body = JSON.stringify({
    event: "charge.dispute.create",
    data: {
      id: 2867,
      transaction: { id: 5_991_760, reference: "ref-123" },
      customer: { email: "private@example.test" },
      messages: [{ body: "private evidence" }],
    },
  });
  const signatureHeader = createHmac("sha512", "sk_test_secret").update(body).digest("hex");
  const input = {
    registry,
    scope,
    providerId: "paystack",
    rawBody: body,
    signatureHeader,
    secret: "sk_test_secret",
    headers: new Headers({ "x-paystack-signature": signatureHeader }),
  };
  expect(await ingestProviderEvent({ ...input, rawBody: body + " " })).toEqual({
    status: "invalid",
  });
  const result = await ingestProviderEvent(input);
  expect(result).toMatchObject({ status: "recorded", duplicate: false });
  expect(await ingestProviderEvent(input)).toMatchObject({ status: "recorded", duplicate: true });
  const rows = (await listAs(context, { collection: "provider_event" })).items;
  expect(rows).toHaveLength(1);
  expect(rows[0]?.doc).toMatchObject({
    reference: "ref-123",
    paystackDisputeEvidence: {
      disputeId: "2867",
      transactionId: "5991760",
      reference: "ref-123",
    },
  });
  expect(JSON.stringify(rows[0]?.doc)).not.toContain("private");
  for (const token of [undefined, owner, staff]) {
    expect(
      await (
        await op("get", { token, input: { collection: "provider_event", id: rows[0]?.id } })
      ).json(),
    ).toEqual({ result: null });
  }
  if (result.status !== "recorded") {
    throw new Error("event missing");
  }
  const claim = await claimProviderEvent({
    eventId: result.eventId,
    providerId: "paystack",
    scope,
  });
  if (claim.status !== "claimed" || !claim.event.reference) {
    throw new Error("claim missing");
  }
  const storedClaim = {
    eventId: result.eventId,
    providerId: "paystack",
    scope,
    token: claim.token,
    deliveryId: claim.event.deliveryId,
    eventType: claim.event.eventType,
    reference: claim.event.reference,
    bodyDigest: claim.event.bodyDigest,
    paystackDisputeEvidence: claim.event.paystackDisputeEvidence,
  };
  const storage = await getStorage();
  expect(await storage.transaction((tx) => checkProviderEventClaim(tx, storedClaim))).toBe(true);
  const current = (await listAs(context, { collection: "provider_event" })).items[0];
  await commitDocument(
    "provider_event",
    current.id,
    { ...current.doc, paystackDisputeEvidence: {} },
    { ctx: context },
  );
  expect(await storage.transaction((tx) => checkProviderEventClaim(tx, storedClaim))).toBe(false);
});
