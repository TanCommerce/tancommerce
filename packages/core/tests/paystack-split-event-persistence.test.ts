import { createHmac } from "node:crypto";
import { commitDocument, getStorage, listAs } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { createPaystackPaymentProvider } from "../../paystack/src/index.ts";
import { ingestProviderEvent } from "../src/index.ts";
import { createScopedPaymentProviderRegistry } from "../src/payment-provider/registry.ts";
import { checkProviderEventClaim, claimProviderEvent } from "../src/provider-event-work.ts";
import { context, op, owner, staff } from "./checkout-fixture.ts";

it("persists minimal signed split evidence atomically and keeps it private", async () => {
  const scope = { marketplace: "market-a", account: "463433", environment: "test" } as const;
  const registry = createScopedPaymentProviderRegistry();
  registry.register(scope, createPaystackPaymentProvider(scope, { scheme: "legacy" }));
  const body = JSON.stringify({
    event: "charge.success",
    data: {
      id: 123,
      reference: "ref-123",
      status: "success",
      amount: 10_000,
      currency: "NGN",
      customer: { email: "private@example.test" },
      split: {
        formula: {
          type: "flat",
          bearer_type: "account",
          integration: 463_433,
          subaccounts: [
            { subaccount_code: "ACCT_a", share: 4000 },
            { subaccount_code: "ACCT_b", share: 3000 },
          ],
        },
        shares: {
          paystack: 100,
          integration: 2900,
          subaccounts: [
            { subaccount_code: "ACCT_a", amount: 4000 },
            { subaccount_code: "ACCT_b", amount: 3000 },
          ],
        },
      },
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
  const result = await ingestProviderEvent(input);
  expect(result).toMatchObject({ status: "recorded", duplicate: false });
  expect(await ingestProviderEvent(input)).toMatchObject({ status: "recorded", duplicate: true });
  const rows = (await listAs(context, { collection: "provider_event" })).items;
  expect(rows).toHaveLength(1);
  expect(rows[0]?.doc.paystackSplitEvidence).toMatchObject({
    reference: "ref-123",
    paymentId: "123",
    amount: 10_000,
    integration: "463433",
    sellers: [
      { subaccount: "ACCT_a", amount: 4000 },
      { subaccount: "ACCT_b", amount: 3000 },
    ],
  });
  expect(JSON.stringify(rows[0]?.doc)).not.toContain("private@example.test");
  for (const token of [undefined, owner, staff]) {
    expect(
      await (
        await op("get", { token, input: { collection: "provider_event", id: rows[0]?.id } })
      ).json(),
    ).toEqual({ result: null });
  }
  expect(await ingestProviderEvent({ ...input, rawBody: body + " " })).toEqual({
    status: "invalid",
  });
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
  expect(claim.event.paystackSplitEvidence).toMatchObject({
    reference: "ref-123",
    paymentId: "123",
  });
  const storedClaim = {
    eventId: result.eventId,
    providerId: "paystack",
    scope,
    token: claim.token,
    deliveryId: claim.event.deliveryId,
    eventType: claim.event.eventType,
    reference: claim.event.reference,
    bodyDigest: claim.event.bodyDigest,
    paystackSplitEvidence: claim.event.paystackSplitEvidence,
  };
  const storage = await getStorage();
  expect(await storage.transaction((tx) => checkProviderEventClaim(tx, storedClaim))).toBe(true);
  const current = (await listAs(context, { collection: "provider_event" })).items[0];
  await commitDocument(
    "provider_event",
    current.id,
    { ...current.doc, paystackSplitEvidence: {} },
    { ctx: context },
  );
  expect(await storage.transaction((tx) => checkProviderEventClaim(tx, storedClaim))).toBe(false);
});
