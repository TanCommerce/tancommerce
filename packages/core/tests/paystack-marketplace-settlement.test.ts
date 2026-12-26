import { createHmac, randomUUID } from "node:crypto";
import { createCmsApiHandler } from "@tanstack/cms-api/http";
import { createCmsClient } from "@tanstack/cms-client";
import {
  commitDocument,
  getAs,
  getStorage,
  listAs,
  publicContext,
} from "@tanstack/cms-core/server";
import type { CmsOpContext } from "@tanstack/cms-core";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { expect, it, vi } from "vite-plus/test";
import {
  createPaystackDisputeClient,
  createPaystackHostedProvider,
  createPaystackMarketplaceRefundAdapter,
} from "../../paystack/src/index.ts";
import { getCheckoutQuote } from "../src/checkout-quote.ts";
import { confirmCheckout } from "../src/checkout-store.ts";
import {
  beginSellerOnboarding,
  completeSellerOnboarding,
  refreshPaystackSellerCapability,
} from "../src/marketplace-onboarding.ts";
import { createScopedPaymentProviderRegistry } from "../src/payment-provider/registry.ts";
import { startProviderCheckout } from "../src/provider-checkout-start.ts";
import { ingestProviderEvent } from "../src/provider-event.ts";
import { handleProviderPaymentWebhook, recoverProviderPaymentEvents } from "../src/index.ts";
import { processProviderPaymentEvent } from "../src/provider-payment-recovery.ts";
import { reconcileProviderCheckout } from "../src/provider-checkout-settlement.ts";
import { marketplaceRecoveryOps } from "../src/marketplace-recovery-ops.ts";
import { recoverMarketplaceDisputeAlerts } from "../src/index.ts";
import { reserveMarketplaceRefund } from "../src/marketplace-refund-reservation.ts";
import {
  processPaystackMarketplaceDisputeEvent,
  readMarketplaceDispute,
} from "../src/marketplace-disputes.ts";
import { readMarketplaceSellerOrder } from "../src/marketplace-seller-order.ts";
import {
  claimMarketplaceRefundDispatch,
  dispatchClaimedPaystackMarketplaceRefund,
  processPaystackMarketplaceRefund,
  recoverPaystackMarketplaceRefunds,
  reconcilePaystackMarketplaceRefund,
  restockMarketplaceRefund,
  processMarketplaceRefundNotice,
  recoverMarketplaceRefundNotices,
} from "../src/marketplace-refund-dispatch.ts";
import {
  context,
  grantedStaff,
  op,
  origin,
  owner,
  refundGrant,
  setItem,
} from "./checkout-fixture.ts";

function typedClient(token: string) {
  return createCmsClient({
    baseUrl: origin,
    fetch: (requestInfo, init) => {
      const request = new Request(requestInfo, init);
      const headers = new Headers(request.headers);
      headers.set("origin", origin);
      headers.set("cookie", `test-session=${token}`);
      return createCmsApiHandler()(new Request(request, { headers }));
    },
  });
}

it.each([
  [false, false],
  [true, false],
  [false, true],
  [true, true],
])(
  "settles and refunds with lost response %s and partial selection %s",
  async (lostResponse, partial) => {
    const refundAmount = partial ? 2300 : 4600;
    const refundedStatus = partial ? "partially_refunded" : "refunded";
    const scope = { marketplace: "market-a", account: "463433", environment: "test" } as const;
    const subjects = [
      { sellerId: "a", sellerSubject: "user-a" },
      { sellerId: "b", sellerSubject: "user-b" },
    ];
    for (const variantId of ["sand", "slate"]) {
      const row = await getAs(context, { collection: "product_variant", id: variantId });
      if (!row) {
        throw new Error("variant missing");
      }
      await commitDocument(
        "product_variant",
        variantId,
        { ...row.doc, currency: "NGN" },
        { ctx: context },
      );
      await setItem(owner, variantId, 1);
    }
    const pricing = {
      request: new Request(origin),
      marketplace: {
        lockForCheckout: async () => {},
        resolve: async () => ({
          marketplaceId: "market-a",
          policyRevision: "v1",
          defaultCommissionBps: 3000,
          feeBearer: "platform" as const,
          routing: "payment" as const,
          lines: [
            { variantId: "sand", sellerId: "a" },
            { variantId: "slate", sellerId: "b" },
          ],
          discounts: [],
        }),
      },
    };
    const quote = await getCheckoutQuote("tancommerce", "shopper:first", pricing);
    const attempt = await confirmCheckout(
      "tancommerce",
      "shopper:first",
      quote.version,
      randomUUID(),
      pricing,
    );
    for (const seller of subjects) {
      const identity = { ...seller, scope, providerId: "paystack", currency: "NGN" };
      const challenge = await beginSellerOnboarding({
        ...identity,
        actor: "staff",
        expiresInMs: 60_000,
      });
      await completeSellerOnboarding({
        ...identity,
        token: challenge.token,
        verify: async () => ({
          providerAccountRef: `ACCT_seller${seller.sellerId}`,
          country: "NG",
          currency: "NGN",
          proofId: `proof-${seller.sellerId}`,
        }),
      });
      await refreshPaystackSellerCapability({
        ...identity,
        inspect: async () => ({ status: "active" }),
      });
    }
    const reference = `tc-${attempt.id}`;
    let persistedDispatchingAttempt = false;
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      if (init?.method === "GET") {
        return Response.json({
          status: true,
          data: {
            integration: 463_433,
            managed_by_integration: 463_433,
            domain: "test",
            subaccount_code: String(url).split("/").at(-1),
            currency: "NGN",
            active: true,
            is_verified: true,
          },
        });
      }
      const saved = await getAs(context, { collection: "checkout_attempt", id: attempt.id });
      const providerAttempt = saved?.doc.providerAttempt;
      persistedDispatchingAttempt =
        typeof providerAttempt === "object" &&
        providerAttempt !== null &&
        !Array.isArray(providerAttempt) &&
        providerAttempt.state === "dispatching" &&
        providerAttempt.reference === reference;
      if (lostResponse) {
        throw new Error("connection lost after submission");
      }
      return Response.json({
        status: true,
        data: {
          reference,
          authorization_url: "https://checkout.paystack.com/session",
          access_code: "session",
        },
      });
    });
    const bundle = createPaystackHostedProvider({
      scope,
      apiKey: "sk_test_fixture",
      allowedCallbackOrigins: ["https://shop.example"],
      webhook: { scheme: "legacy" },
      verifiedCurrencies: ["NGN"],
      assertAccount: async () => true,
      marketplace: { verifiedCurrencies: ["NGN"], maxSubaccounts: 2 },
      fetch: fetcher,
    });
    const registry = createScopedPaymentProviderRegistry();
    registry.register(scope, bundle.provider);
    const options = {
      registry,
      scope,
      providerId: "paystack",
      requirements: {
        style: "hosted" as const,
        currency: "NGN",
        paymentMethods: [],
        features: [],
        marketplace: { timing: "payment" as const, feeBearer: "platform" as const },
      },
      marketplace: { resolveSellerSubjects: async () => subjects },
      successUrl: "https://shop.example/return",
      cancelUrl: "https://shop.example/cancel",
    };
    await expect(
      startProviderCheckout(
        "tancommerce",
        "shopper:other",
        attempt.id,
        options,
        "buyer@example.com",
      ),
    ).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
    const started = await startProviderCheckout(
      "tancommerce",
      "shopper:first",
      attempt.id,
      options,
      "buyer@example.com",
    );
    expect(persistedDispatchingAttempt).toBe(true);
    expect(started).toMatchObject(
      lostResponse
        ? { status: "unknown" }
        : { status: "ready", url: "https://checkout.paystack.com/session" },
    );
    expect(
      await startProviderCheckout(
        "tancommerce",
        "shopper:first",
        attempt.id,
        options,
        "buyer@example.com",
      ),
    ).toEqual(started);
    const posts = fetcher.mock.calls.filter(([, init]) => init?.method === "POST");
    expect(posts).toHaveLength(1);
    expect(JSON.parse(String(posts[0][1]?.body))).toMatchObject({
      amount: "4600",
      reference,
      split: {
        bearer_type: "account",
        subaccounts: [
          { subaccount: "ACCT_sellera", share: 1610 },
          { subaccount: "ACCT_sellerb", share: 1610 },
        ],
      },
    });
    const split = {
      formula: {
        type: "flat",
        bearer_type: "account",
        integration: 463_433,
        subaccounts: [
          { subaccount_code: "ACCT_sellera", share: 1610 },
          { subaccount_code: "ACCT_sellerb", share: 1610 },
        ],
      },
      shares: {
        paystack: 100,
        integration: 1280,
        subaccounts: [
          { subaccount_code: "ACCT_sellera", amount: 1610 },
          { subaccount_code: "ACCT_sellerb", amount: 1610 },
        ],
      },
    };
    async function ingest(body: string) {
      const signatureHeader = createHmac("sha512", "sk_test_secret").update(body).digest("hex");
      return ingestProviderEvent({
        registry,
        scope,
        providerId: "paystack",
        rawBody: body,
        signatureHeader,
        secret: "sk_test_secret",
        headers: new Headers({ "x-paystack-signature": signatureHeader }),
      });
    }
    const noSplit = await ingest(
      JSON.stringify({
        event: "charge.success",
        data: { id: 123, reference, status: "success", amount: 4600, currency: "NGN" },
      }),
    );
    if (noSplit.status !== "recorded") {
      throw new Error("event missing");
    }
    const verify = vi.fn(async () => ({
      status: "verified_paid" as const,
      reference,
      paymentId: "123",
      amount: { amount: 4600, currency: "NGN" },
    }));
    expect(
      await processProviderPaymentEvent({
        eventId: noSplit.eventId,
        providerId: "paystack",
        scope,
        eventTypes: ["charge.success"],
        verify,
        retryAfterMs: 0,
      }),
    ).toBe("retry");
    expect(verify).not.toHaveBeenCalled();
    expect(
      await reconcileProviderCheckout({
        checkoutId: attempt.id,
        providerId: "paystack",
        scope,
        verify,
      }),
    ).toBe("pending");
    const wrongSplit = structuredClone(split);
    wrongSplit.formula.subaccounts[0].share = 1600;
    wrongSplit.formula.subaccounts[1].share = 1620;
    wrongSplit.shares.subaccounts[0].amount = 1600;
    wrongSplit.shares.subaccounts[1].amount = 1620;
    const wrong = await ingest(
      JSON.stringify({
        event: "charge.success",
        data: {
          id: 123,
          reference,
          status: "success",
          amount: 4600,
          currency: "NGN",
          split: wrongSplit,
        },
      }),
    );
    if (wrong.status !== "recorded") {
      throw new Error("event missing");
    }
    expect(
      await processProviderPaymentEvent({
        eventId: wrong.eventId,
        providerId: "paystack",
        scope,
        eventTypes: ["charge.success"],
        verify,
        retryAfterMs: 0,
      }),
    ).toBe("retry");
    expect(verify).not.toHaveBeenCalled();
    const good = await ingest(
      JSON.stringify({
        event: "charge.success",
        data: { id: 123, reference, status: "success", amount: 4600, currency: "NGN", split },
      }),
    );
    if (good.status !== "recorded") {
      throw new Error("event missing");
    }
    const disputeEvent = await ingest(
      JSON.stringify({
        event: "charge.dispute.create",
        data: {
          id: 2867,
          transaction: { id: 123, reference },
          customer: { email: "private@example.test" },
        },
      }),
    );
    if (disputeEvent.status !== "recorded") {
      throw new Error("dispute event missing");
    }
    const disputeFetch = vi.fn<typeof fetch>(async () =>
      Response.json({
        status: true,
        data: {
          id: 2867,
          domain: "test",
          status: "pending",
          updatedAt: "2026-01-02T03:04:05.000Z",
          transaction: { id: 123, domain: "test", reference, amount: 4600, currency: "NGN" },
        },
      }),
    );
    const disputeClient = createPaystackDisputeClient({
      scope,
      apiKey: "sk_test_fixture",
      assertAccount: async () => true,
      fetch: disputeFetch,
    });
    const inspect = vi.fn(disputeClient.inspect);
    const disputeInput = {
      eventId: disputeEvent.eventId,
      reader: { scope, inspect },
      retryAfterMs: 0,
    };
    expect(await processPaystackMarketplaceDisputeEvent(disputeInput)).toBe("retry");
    expect(inspect).not.toHaveBeenCalled();
    verify.mockResolvedValueOnce({
      status: "verified_paid",
      reference,
      paymentId: "999",
      amount: { amount: 4600, currency: "NGN" },
    });
    expect(
      await processProviderPaymentEvent({
        eventId: good.eventId,
        providerId: "paystack",
        scope,
        eventTypes: ["charge.success"],
        verify,
        retryAfterMs: 0,
      }),
    ).toBe("retry");
    expect(await getAs(context, { collection: "order", id: attempt.id })).toBeNull();
    expect(
      await processProviderPaymentEvent({
        eventId: good.eventId,
        providerId: "paystack",
        scope,
        eventTypes: ["charge.success"],
        verify,
        retryAfterMs: 0,
      }),
    ).toBe("processed");
    const dispute = await processPaystackMarketplaceDisputeEvent(disputeInput);
    expect(dispute).toMatchObject({ status: "processed" });
    if (typeof dispute !== "object") {
      throw new Error("dispute observation missing");
    }
    expect(inspect).toHaveBeenCalledWith({
      disputeId: "2867",
      transactionId: "123",
      reference,
      amount: { amount: 4600, currency: "NGN" },
    });
    expect(await processPaystackMarketplaceDisputeEvent(disputeInput)).toBe("processed");
    const reminderBody = JSON.stringify({
      event: "charge.dispute.remind",
      data: { id: 2867, transaction: { id: 123, reference } },
    });
    const signature = createHmac("sha512", "sk_test_secret").update(reminderBody).digest("hex");
    const webhook = {
      registry,
      scope,
      providerId: "paystack",
      signatureHeaderName: "x-paystack-signature",
      secret: "sk_test_secret",
      eventTypes: ["charge.success"],
      verify,
      retryAfterMs: 0,
    };
    const webhookRequest = () =>
      new Request("https://store.example.test/paystack", {
        method: "POST",
        body: reminderBody,
        headers: { "x-paystack-signature": signature },
      });
    expect((await handleProviderPaymentWebhook(webhookRequest(), webhook)).status).toBe(503);
    const reminder = await ingest(reminderBody);
    if (reminder.status !== "recorded") {
      throw new Error("dispute reminder missing");
    }
    expect(reminder.duplicate).toBe(true);
    const recovered = await recoverProviderPaymentEvents({
      ...webhook,
      disputeReader: { scope, inspect },
    });
    expect(recovered.items).toContainEqual({ eventId: reminder.eventId, status: dispute });
    expect(
      (
        await handleProviderPaymentWebhook(webhookRequest(), {
          ...webhook,
          disputeReader: { scope, inspect },
        })
      ).status,
    ).toBe(200);
    expect((await listAs(context, { collection: "marketplace_dispute" })).items).toHaveLength(1);
    await expect(
      readMarketplaceDispute({
        disputeObservationId: dispute.disputeObservationId,
        authorize: async () => false,
      }),
    ).rejects.toThrow("not found");
    const disputeView = await readMarketplaceDispute({
      disputeObservationId: dispute.disputeObservationId,
      authorize: async () => true,
    });
    expect(disputeView).toMatchObject({
      orderId: attempt.id,
      disputedAmount: "unknown",
      sellerRecovery: "not_observed",
      sellerAllocations: [
        { sellerId: "a", amount: 1610 },
        { sellerId: "b", amount: 1610 },
      ],
    });
    expect(JSON.stringify(disputeView)).not.toContain("private@example.test");
    const alertNotify = vi.fn(
      async (_input: {
        stage: string;
        sellerAllocations: Array<{ sellerId: string; amount: number }>;
      }) => {},
    );
    const alertInput = {
      alertAfterMs: 0,
      escalateAfterMs: 0,
      authorize: async () => true,
      notify: alertNotify,
    };
    expect(
      await recoverMarketplaceDisputeAlerts({
        alertAfterMs: 0,
        escalateAfterMs: 0,
        authorize: alertInput.authorize,
      }),
    ).toMatchObject({
      items: [],
      warning: "notification_channel_unavailable",
    });
    expect(await recoverMarketplaceDisputeAlerts(alertInput)).toMatchObject({
      items: [{ disputeObservationId: dispute.disputeObservationId, status: "sent" }],
    });
    expect(alertNotify).toHaveBeenCalledTimes(1);
    expect(alertNotify.mock.calls[0]?.[0]).toMatchObject({
      stage: "escalation",
      sellerAllocations: [
        { sellerId: "a", amount: 1610 },
        { sellerId: "b", amount: 1610 },
      ],
    });
    expect(await recoverMarketplaceDisputeAlerts(alertInput)).toMatchObject({ items: [] });
    const recoveryOps = marketplaceRecoveryOps({
      listAuthorizedTargets: async () => ({ targetIds: [], nextCursor: null }),
      authorize: async ({ checkoutId, action, kind }) =>
        checkoutId === attempt.id &&
        (action === "read" || action === "retry") &&
        kind === "fulfillment",
    });
    const staffContext: CmsOpContext = {
      actor: "api",
      request: new Request(origin),
      access: publicContext(),
      session: {
        isAuthenticated: true,
        isAdmin: true,
        role: "admin",
        user: { id: "staff" },
        permissions: [],
      },
    };
    const getDispute = recoveryOps[2];
    const listDisputes = recoveryOps[3];
    const acknowledgeAlert = recoveryOps[4];
    expect(
      await getDispute.run({ disputeObservationId: dispute.disputeObservationId }, staffContext),
    ).toMatchObject({ orderId: attempt.id });
    expect(await listDisputes.run({ orderId: attempt.id }, staffContext)).toMatchObject({
      items: [{ disputeObservationId: dispute.disputeObservationId }],
      nextCursor: null,
    });
    expect(
      await acknowledgeAlert.run(
        { disputeObservationId: dispute.disputeObservationId },
        staffContext,
      ),
    ).toMatchObject({ duplicate: false });
    expect(
      await acknowledgeAlert.run(
        { disputeObservationId: dispute.disputeObservationId },
        staffContext,
      ),
    ).toMatchObject({ duplicate: true });
    await expect(
      getDispute.run(
        { disputeObservationId: dispute.disputeObservationId },
        { ...staffContext, actor: "mcp" },
      ),
    ).rejects.toThrow("access");

    const sellerView = await readMarketplaceSellerOrder({
      orderId: attempt.id,
      sellerId: "a",
      authorize: async ({ sellerId, marketplaceId }) =>
        sellerId === "a" && marketplaceId === "market-a",
    });
    expect(sellerView).toMatchObject({
      currency: "NGN",
      sellerShare: 1610,
      split: { status: "original_split_observed", amount: 1610 },
      lines: [{ lineId: "sand" }],
    });
    expect(JSON.stringify(sellerView)).not.toContain("slate");
    expect(JSON.stringify(sellerView)).not.toContain("ACCT_");
    const requestId = randomUUID();
    expect(
      await reserveMarketplaceRefund({
        orderId: attempt.id,
        requestId,
        actor: "staff",
        exposureAcknowledged: true,
        selection: partial
          ? { kind: "partial", lines: [{ lineId: "sand", quantity: 1 }], shipping: 0, tax: 0 }
          : { kind: "full" },
      }),
    ).toMatchObject({ amount: refundAmount });
    const noticeInput = { orderId: attempt.id, requestId };
    expect(
      (
        await op("tancommerceRequestMarketplaceRefundNotice", {
          input: noticeInput,
          method: "POST",
        })
      ).status,
    ).not.toBe(200);
    refundGrant.mockImplementation(
      async ({ session, action, orderId }) =>
        session.user?.id === "grantedStaff" && action === "notify" && orderId === attempt.id,
    );
    const queued = await op("tancommerceRequestMarketplaceRefundNotice", {
      token: grantedStaff,
      input: noticeInput,
      method: "POST",
    });
    expect(queued.status).toBe(200);
    expect(await queued.json()).toMatchObject({ result: { status: "pending", duplicate: false } });
    expect(
      await typedClient(grantedStaff).call(
        "tancommerceRequestMarketplaceRefundNotice",
        noticeInput,
      ),
    ).toMatchObject({ status: "pending", duplicate: true });
    const delivered = new Set<string>();
    let signalDelivery: (() => void) | undefined;
    let releaseDelivery: (() => void) | undefined;
    const deliveryStarted = new Promise<void>((resolve) => {
      signalDelivery = resolve;
    });
    const deliveryHeld = new Promise<void>((resolve) => {
      releaseDelivery = resolve;
    });
    const notify = vi.fn(async ({ idempotencyKey }: { idempotencyKey: string }) => {
      const first = !delivered.has(idempotencyKey);
      delivered.add(idempotencyKey);
      if (first) {
        signalDelivery?.();
        await deliveryHeld;
        throw new Error("delivery response lost");
      }
    });
    const noticeWorker = { ...noticeInput, authorize: async () => true, notify, retryAfterMs: 0 };
    expect(await processMarketplaceRefundNotice(noticeWorker)).toEqual({ status: "unavailable" });
    expect(notify).not.toHaveBeenCalled();
    const beforeSand = await getAs(context, { collection: "product_variant", id: "sand" });
    const beforeSlate = await getAs(context, { collection: "product_variant", id: "slate" });
    if (!beforeSand || !beforeSlate) {
      throw new Error("variant missing");
    }
    const restock = { orderId: attempt.id, requestId, actor: "staff", authorize: async () => true };
    await expect(restockMarketplaceRefund(restock)).rejects.toThrow(
      "Refund has not been confirmed",
    );
    await expect(
      restockMarketplaceRefund({ ...restock, authorize: async () => false }),
    ).rejects.toThrow("not found");
    let refundStatus = "processed";
    const refundFetch = vi.fn<typeof fetch>(async (url, init) => {
      if (init?.method === "POST") {
        if (lostResponse) {
          throw new Error("response lost");
        }
        const refundReference = JSON.parse(String(init.body)).reference;
        return Response.json({
          status: true,
          data: {
            id: 77,
            integration: 463_433,
            transaction: { id: 123, reference, domain: "test", currency: "NGN" },
            domain: "test",
            currency: "NGN",
            amount: refundAmount,
            status: "pending",
            reference: refundReference,
          },
        });
      }
      if (String(url).includes("/transaction/verify/")) {
        return Response.json({
          status: true,
          data: {
            id: 123,
            status: "success",
            reference,
            amount: 4600,
            currency: "NGN",
            domain: "test",
          },
        });
      }
      return Response.json({
        status: true,
        data: [
          {
            id: 77,
            integration: 463_433,
            transaction: 123,
            domain: "test",
            currency: "NGN",
            amount: refundAmount,
            status: refundStatus,
            reference: new URL(String(url)).searchParams.get("reference"),
          },
        ],
        meta: { total: 1, page: 1, pageCount: 1 },
      });
    });
    const adapter = createPaystackMarketplaceRefundAdapter({
      scope,
      apiKey: "sk_test_fixture",
      allowedCallbackOrigins: ["https://shop.example"],
      webhook: { scheme: "legacy" },
      verifiedCurrencies: ["NGN"],
      marketplace: { verifiedCurrencies: ["NGN"], maxSubaccounts: 2 },
      verifiedSplitRefunds: true,
      assertAccount: async () => true,
      fetch: refundFetch,
    });
    const claim = await claimMarketplaceRefundDispatch({ orderId: attempt.id, requestId });
    if (claim.status !== "claimed") {
      throw new Error("claim missing");
    }
    expect(
      await dispatchClaimedPaystackMarketplaceRefund({
        orderId: attempt.id,
        requestId,
        token: claim.token,
        adapter: { ...adapter, scope: { ...scope, marketplace: "another" } },
      }),
    ).toMatchObject({ status: "unknown" });
    expect(refundFetch).not.toHaveBeenCalled();
    const page = await recoverPaystackMarketplaceRefunds({ adapter, limit: 1 });
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject(
      lostResponse
        ? { orderId: attempt.id, requestId, status: "unknown" }
        : { orderId: attempt.id, requestId, status: "observed", providerStatus: "pending" },
    );
    expect(await getAs(context, { collection: "order", id: attempt.id })).toMatchObject({
      doc: { paymentStatus: "paid" },
    });
    expect(
      await dispatchClaimedPaystackMarketplaceRefund({
        orderId: attempt.id,
        requestId,
        token: claim.token,
        adapter,
      }),
    ).toMatchObject({ status: "ineligible" });
    expect(
      await processPaystackMarketplaceRefund({ orderId: attempt.id, requestId, adapter }),
    ).toMatchObject({ status: "observed", providerStatus: "processed" });
    expect(await getAs(context, { collection: "order", id: attempt.id })).toMatchObject({
      doc: {
        paymentStatus: refundedStatus,
        marketplaceRefundedAmount: refundAmount,
      },
    });
    expect(
      await processMarketplaceRefundNotice({ ...noticeWorker, authorize: async () => false }),
    ).toEqual({ status: "unavailable" });
    expect(notify).not.toHaveBeenCalled();
    const recovery = recoverMarketplaceRefundNotices({
      scope,
      providerId: "paystack",
      authorize: async () => true,
      notify,
      retryAfterMs: 0,
    });
    await deliveryStarted;
    expect(await processMarketplaceRefundNotice(noticeWorker)).toEqual({ status: "unavailable" });
    expect(notify).toHaveBeenCalledTimes(1);
    releaseDelivery?.();
    expect(await recovery).toMatchObject({ items: [{ ...noticeInput, status: "retry" }] });
    expect(await processMarketplaceRefundNotice(noticeWorker)).toEqual({ status: "sent" });
    expect(await processMarketplaceRefundNotice(noticeWorker)).toEqual({ status: "unavailable" });
    expect(notify).toHaveBeenCalledTimes(2);
    const repeatedNotice = await op("tancommerceRequestMarketplaceRefundNotice", {
      token: grantedStaff,
      input: noticeInput,
      method: "POST",
    });
    expect(await repeatedNotice.json()).toMatchObject({
      result: { status: "sent", duplicate: true },
    });
    expect(delivered.size).toBe(1);
    expect(notify.mock.calls[0]?.[0].idempotencyKey).toBe(notify.mock.calls[1]?.[0].idempotencyKey);
    let unavailableRestockError: unknown;
    let sandInventoryAfterUnavailableRestock: number | undefined;
    if (!partial) {
      const slate = await getAs(context, { collection: "product_variant", id: "slate" });
      if (!slate) {
        throw new Error("variant missing");
      }
      await commitDocument(
        "product_variant",
        "slate",
        { ...slate.doc, trackInventory: false },
        { ctx: context },
      );
      try {
        await restockMarketplaceRefund(restock);
      } catch (error) {
        unavailableRestockError = error;
      }
      sandInventoryAfterUnavailableRestock = Number(
        (await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory,
      );
      const changed = await getAs(context, { collection: "product_variant", id: "slate" });
      if (!changed) {
        throw new Error("variant missing");
      }
      await commitDocument(
        "product_variant",
        "slate",
        { ...changed.doc, trackInventory: true },
        { ctx: context },
      );
    }
    expect(unavailableRestockError instanceof Error ? unavailableRestockError.message : null).toBe(
      partial ? null : "Refund inventory is unavailable.",
    );
    expect(sandInventoryAfterUnavailableRestock).toBe(
      partial ? undefined : Number(beforeSand.doc.inventory),
    );
    const raced = Boolean(process.env.TANCOMMERCE_TEST_POSTGRES_URL && !lostResponse && !partial);
    let raceObservation: { transactions: number; unique: number; duplicates: number } | undefined;
    if (raced) {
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
        const results = await Promise.all([
          restockMarketplaceRefund(restock),
          restockMarketplaceRefund(restock),
        ]);
        raceObservation = {
          transactions: transactions.size,
          unique: results.filter((result) => !result.duplicate).length,
          duplicates: results.filter((result) => result.duplicate).length,
        };
      } finally {
        storage.transaction = transaction;
      }
    }
    expect(raceObservation).toEqual(
      raced ? { transactions: 2, unique: 1, duplicates: 1 } : undefined,
    );
    const request = { orderId: attempt.id, requestId };
    expect(
      (await op("tancommerceRestockMarketplaceRefund", { input: request, method: "POST" })).status,
    ).not.toBe(200);
    refundGrant.mockImplementation(
      async ({ session, action, orderId }) =>
        session.user?.id === "grantedStaff" && action === "restock" && orderId === attempt.id,
    );
    const response = await op("tancommerceRestockMarketplaceRefund", {
      token: grantedStaff,
      input: request,
      method: "POST",
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      result: { status: "restocked", duplicate: raced },
    });
    expect(
      await typedClient(grantedStaff).call("tancommerceRestockMarketplaceRefund", request),
    ).toEqual({ status: "restocked", duplicate: true });
    expect(await restockMarketplaceRefund(restock)).toEqual({
      status: "restocked",
      duplicate: true,
    });
    expect(await getAs(context, { collection: "product_variant", id: "sand" })).toMatchObject({
      doc: { inventory: Number(beforeSand.doc.inventory) + 1 },
    });
    expect(await getAs(context, { collection: "product_variant", id: "slate" })).toMatchObject({
      doc: { inventory: Number(beforeSlate.doc.inventory) + (partial ? 0 : 1) },
    });
    refundStatus = "pending";
    expect(
      await reconcilePaystackMarketplaceRefund({ orderId: attempt.id, requestId, adapter }),
    ).toEqual({ status: "unresolved" });
    expect(await getAs(context, { collection: "order", id: attempt.id })).toMatchObject({
      doc: { paymentStatus: refundedStatus, marketplaceRefundedAmount: refundAmount },
    });
    expect(refundFetch.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
    expect(await getAs(context, { collection: "order", id: attempt.id })).toMatchObject({
      doc: {
        amount: 4600,
        currency: "NGN",
        paymentStatus: refundedStatus,
        providerPaymentIdentity: { provider: "paystack", paymentId: "123" },
      },
    });
    expect(await getAs(context, { collection: "order", id: attempt.id })).toMatchObject({
      doc: { marketplaceSettlementEventId: good.eventId },
    });
    const lateDelivery = await ingest(
      JSON.stringify({
        event: "charge.success",
        data: {
          id: 123,
          reference,
          status: "success",
          amount: 4600,
          currency: "NGN",
          split,
          metadata: { delivery: "later" },
        },
      }),
    );
    if (lateDelivery.status !== "recorded") {
      throw new Error("late event missing");
    }
    expect(
      await processProviderPaymentEvent({
        eventId: lateDelivery.eventId,
        providerId: "paystack",
        scope,
        eventTypes: ["charge.success"],
        verify,
        retryAfterMs: 0,
      }),
    ).toBe("processed");
    expect(await getAs(context, { collection: "order", id: attempt.id })).toMatchObject({
      doc: {
        paymentStatus: refundedStatus,
        marketplaceRefundedAmount: refundAmount,
        marketplaceSettlementEventId: good.eventId,
      },
    });
    expect(
      await processProviderPaymentEvent({
        eventId: good.eventId,
        providerId: "paystack",
        scope,
        eventTypes: ["charge.success"],
        verify,
        retryAfterMs: 0,
      }),
    ).toBe("processed");
    const eventRow = await getAs(context, { collection: "provider_event", id: good.eventId });
    if (!eventRow) {
      throw new Error("settlement event missing");
    }
    await commitDocument(
      "provider_event",
      good.eventId,
      { ...eventRow.doc, account: "999999" },
      { ctx: context },
    );
    await expect(
      readMarketplaceSellerOrder({
        orderId: attempt.id,
        sellerId: "a",
        authorize: async () => true,
      }),
    ).rejects.toThrow("Seller split observation is unavailable");
  },
  30_000,
);
