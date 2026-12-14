import { randomUUID } from "node:crypto";
import { createCmsApiHandler } from "@tanstack/cms-api/http";
import { createCmsClient } from "@tanstack/cms-client";
import type { CmsOpContext } from "@tanstack/cms-core";
import type { StorageOps } from "@tanstack/cms-core/storage";
import {
  commitDocument,
  getAs,
  getStorage,
  listAs,
  publicContext,
} from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { getCheckoutQuote } from "../src/checkout-quote.ts";
import { confirmCheckout } from "../src/checkout-store.ts";
import { createCartOps } from "../src/cart.ts";
import { marketplaceFulfillmentOps } from "../src/marketplace-fulfillment-ops.ts";
import {
  claimMarketplaceDispatch,
  claimMarketplaceDispatchInTransaction,
  recordMarketplaceFulfillment,
  revokeMarketplaceFulfillment,
} from "../src/marketplace-fulfillment.ts";
import {
  context,
  editor,
  fulfillmentEvidence,
  fulfillmentGrant,
  grantedStaff,
  op,
  origin,
  owner,
  setItem,
  staff,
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

async function paidOrder() {
  await setItem(owner, "sand", 2);
  await setItem(owner, "slate", 1);
  const pricing = {
    request: new Request(origin),
    marketplace: {
      lockForCheckout: async () => {},
      resolve: async () => ({
        marketplaceId: "market-a",
        policyRevision: "v1",
        defaultCommissionBps: 3000,
        feeBearer: "platform" as const,
        routing: "fulfillment" as const,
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
  const row = await getAs(context, { collection: "checkout_attempt", id: attempt.id });
  if (!row) {
    throw new Error("missing attempt");
  }
  await commitDocument(
    "checkout_attempt",
    attempt.id,
    { ...row.doc, paymentStatus: "paid", reservationState: "consumed" },
    { ctx: context },
  );
  await commitDocument(
    "order",
    attempt.id,
    {
      checkoutAttemptId: attempt.id,
      orderNumber: attempt.id,
      stripePaymentIntentId: "pi_fixture",
      amount: quote.payableAmount,
      currency: quote.currency,
      items: quote.items,
      fulfillmentStatus: "ready",
      status: "paid",
      paymentStatus: "paid",
      published: false,
    },
    { ctx: context },
  );
  return attempt.id;
}

it("requires all seller units and prevents cross-seller fulfillment", async () => {
  const orderId = await paidOrder();
  const input = {
    orderId,
    sellerId: "a",
    actor: "staff-a",
    expectedRevision: 0,
    evidenceRevision: "fulfillment-v1",
  };
  await expect(
    recordMarketplaceFulfillment({ ...input, units: [{ lineId: "sand", quantity: 1 }] }),
  ).rejects.toThrow();
  await expect(
    recordMarketplaceFulfillment({ ...input, units: [{ lineId: "slate", quantity: 1 }] }),
  ).rejects.toThrow();
  expect(
    await recordMarketplaceFulfillment({ ...input, units: [{ lineId: "sand", quantity: 2 }] }),
  ).toMatchObject({ status: "fulfilled", revision: 1 });
  await expect(
    recordMarketplaceFulfillment({ ...input, units: [{ lineId: "sand", quantity: 2 }] }),
  ).rejects.toThrow();
  const rows = (await listAs(context, { collection: "marketplace_fulfillment_ledger" })).items;
  expect(rows).toHaveLength(1);
  for (const token of [undefined, owner, staff]) {
    expect(
      await (
        await op("get", {
          token,
          input: { collection: "marketplace_fulfillment_ledger", id: rows[0].id },
        })
      ).json(),
    ).toEqual({ result: null });
  }
}, 20_000);

it("prevents dispatch when revocation commits first", async () => {
  const orderId = await paidOrder();
  await recordMarketplaceFulfillment({
    orderId,
    sellerId: "a",
    actor: "staff-a",
    expectedRevision: 0,
    evidenceRevision: "v1",
    units: [{ lineId: "sand", quantity: 2 }],
  });
  expect(
    await revokeMarketplaceFulfillment({
      orderId,
      sellerId: "a",
      actor: "staff-a",
      expectedRevision: 1,
    }),
  ).toMatchObject({ status: "revoked", revision: 2, reconciliationRequired: false });
  expect(await claimMarketplaceDispatch({ orderId, sellerId: "a" })).toEqual({
    status: "ineligible",
  });
}, 20_000);

it("records a reconciliation exception when revocation follows a claim", async () => {
  const orderId = await paidOrder();
  await recordMarketplaceFulfillment({
    orderId,
    sellerId: "a",
    actor: "staff-a",
    expectedRevision: 0,
    evidenceRevision: "v1",
    units: [{ lineId: "sand", quantity: 2 }],
  });
  expect(await claimMarketplaceDispatch({ orderId, sellerId: "a" })).toMatchObject({
    status: "claimed",
  });
  expect(await claimMarketplaceDispatch({ orderId, sellerId: "a" })).toEqual({
    status: "already_claimed",
  });
  expect(
    await revokeMarketplaceFulfillment({
      orderId,
      sellerId: "a",
      actor: "staff-a",
      expectedRevision: 1,
    }),
  ).toMatchObject({ status: "revoked", revision: 2, reconciliationRequired: true });
  expect(await claimMarketplaceDispatch({ orderId, sellerId: "a" })).toEqual({
    status: "ineligible",
  });
}, 20_000);

it("rolls back a dispatch claim with its caller transaction", async () => {
  const orderId = await paidOrder();
  await recordMarketplaceFulfillment({
    orderId,
    sellerId: "a",
    actor: "staff-a",
    expectedRevision: 0,
    evidenceRevision: "v1",
    units: [{ lineId: "sand", quantity: 2 }],
  });
  const storage = await getStorage();
  await expect(
    storage.transaction(async (transaction) => {
      expect(
        await claimMarketplaceDispatchInTransaction(transaction, { orderId, sellerId: "a" }),
      ).toMatchObject({ status: "claimed" });
      throw new Error("abort enclosing movement transaction");
    }),
  ).rejects.toThrow("abort enclosing movement transaction");
  expect(await claimMarketplaceDispatch({ orderId, sellerId: "a" })).toMatchObject({
    status: "claimed",
  });
}, 20_000);

it("serializes competing revocation and dispatch without asserting provider submission", async () => {
  const orderId = await paidOrder();
  await recordMarketplaceFulfillment({
    orderId,
    sellerId: "a",
    actor: "staff-a",
    expectedRevision: 0,
    evidenceRevision: "v1",
    units: [{ lineId: "sand", quantity: 2 }],
  });
  const [revocation, claim] = await Promise.all([
    revokeMarketplaceFulfillment({ orderId, sellerId: "a", actor: "staff-a", expectedRevision: 1 }),
    claimMarketplaceDispatch({ orderId, sellerId: "a" }),
  ]);
  expect(revocation.reconciliationRequired).toBe(claim.status === "claimed");
  expect(await claimMarketplaceDispatch({ orderId, sellerId: "a" })).toEqual({
    status: "ineligible",
  });
}, 20_000);

it.skipIf(!process.env.TANCOMMERCE_TEST_POSTGRES_URL)(
  "serializes revocation and dispatch in overlapping PostgreSQL transactions",
  async () => {
    const orderId = await paidOrder();
    await recordMarketplaceFulfillment({
      orderId,
      sellerId: "a",
      actor: "staff-a",
      expectedRevision: 0,
      evidenceRevision: "v1",
      units: [{ lineId: "sand", quantity: 2 }],
    });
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
      const [revocation, claim] = await Promise.all([
        revokeMarketplaceFulfillment({
          orderId,
          sellerId: "a",
          actor: "staff-a",
          expectedRevision: 1,
        }),
        claimMarketplaceDispatch({ orderId, sellerId: "a" }),
      ]);
      expect(transactions.size).toBe(2);
      expect(revocation.reconciliationRequired).toBe(claim.status === "claimed");
      expect(await claimMarketplaceDispatch({ orderId, sellerId: "a" })).toEqual({
        status: "ineligible",
      });
    } finally {
      storage.transaction = transaction;
    }
  },
  30_000,
);

it.skipIf(!process.env.TANCOMMERCE_TEST_POSTGRES_URL).each(["revoke", "claim"] as const)(
  "preserves the %s winner while a competing PostgreSQL transaction waits",
  async (winner) => {
    const orderId = await paidOrder();
    await recordMarketplaceFulfillment({
      orderId,
      sellerId: "a",
      actor: "staff-a",
      expectedRevision: 0,
      evidenceRevision: "v1",
      units: [{ lineId: "sand", quantity: 2 }],
    });
    const storage = await getStorage();
    const transaction = storage.transaction.bind(storage);
    let locked: (() => void) | undefined;
    const firstLocked = new Promise<void>((resolve) => {
      locked = resolve;
    });
    let waiting: (() => void) | undefined;
    const secondWaiting = new Promise<void>((resolve) => {
      waiting = resolve;
    });
    let release: (() => void) | undefined;
    const releaseFirst = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered = 0;
    storage.transaction = (run) =>
      transaction(async (tx) => {
        const number = ++entered;
        if (number <= 2) {
          const get = tx.getDocument.bind(tx);
          tx.getDocument = async (collection, documentId) => {
            const pending = get(collection, documentId);
            if (collection === "checkout_attempt" && documentId === orderId) {
              if (number === 1) {
                const result = await pending;
                locked?.();
                await releaseFirst;
                return result;
              }
              waiting?.();
            }
            return pending;
          };
        }
        return run(tx);
      });
    const revoke = () =>
      revokeMarketplaceFulfillment({
        orderId,
        sellerId: "a",
        actor: "staff-a",
        expectedRevision: 1,
      });
    const claim = () => claimMarketplaceDispatch({ orderId, sellerId: "a" });
    try {
      const first = winner === "revoke" ? revoke() : claim();
      await firstLocked;
      const second = winner === "revoke" ? claim() : revoke();
      await secondWaiting;
      release?.();
      const results = await Promise.all([first, second]);
      if (winner === "revoke") {
        expect(results[0]).toMatchObject({ status: "revoked", reconciliationRequired: false });
        expect(results[1]).toEqual({ status: "ineligible" });
      } else {
        expect(results[0]).toMatchObject({ status: "claimed" });
        expect(results[1]).toMatchObject({ status: "revoked", reconciliationRequired: true });
      }
      expect(entered).toBeGreaterThanOrEqual(2);
    } finally {
      release?.();
      storage.transaction = transaction;
    }
  },
  30_000,
);

it("isolates seller claims and rejects corrupted ledger history", async () => {
  const orderId = await paidOrder();
  await recordMarketplaceFulfillment({
    orderId,
    sellerId: "a",
    actor: "staff-a",
    expectedRevision: 0,
    evidenceRevision: "v1",
    units: [{ lineId: "sand", quantity: 2 }],
  });
  await recordMarketplaceFulfillment({
    orderId,
    sellerId: "b",
    actor: "staff-a",
    expectedRevision: 0,
    evidenceRevision: "v2",
    units: [{ lineId: "slate", quantity: 1 }],
  });
  expect(await claimMarketplaceDispatch({ orderId, sellerId: "a" })).toMatchObject({
    status: "claimed",
  });
  expect(await claimMarketplaceDispatch({ orderId, sellerId: "b" })).toMatchObject({
    status: "claimed",
  });
  const rows = (await listAs(context, { collection: "marketplace_fulfillment_ledger" })).items;
  const row = rows[0];
  if (!row) {
    throw new Error("missing ledger");
  }
  await commitDocument(
    "marketplace_fulfillment_ledger",
    row.id,
    {
      ...row.doc,
      ledger: {
        orderId,
        events: [
          {
            kind: "claimed",
            sellerId: "a",
            revision: 0,
            movementId: `movement-${"0".repeat(64)}`,
            at: 1,
          },
        ],
      },
    },
    { ctx: context },
  );
  await expect(claimMarketplaceDispatch({ orderId, sellerId: "a" })).rejects.toThrow(
    "inconsistent",
  );
}, 20_000);

it("does not claim a seller movement after payment state becomes unpaid", async () => {
  const orderId = await paidOrder();
  await recordMarketplaceFulfillment({
    orderId,
    sellerId: "a",
    actor: "staff-a",
    expectedRevision: 0,
    evidenceRevision: "v1",
    units: [{ lineId: "sand", quantity: 2 }],
  });
  const order = await getAs(context, { collection: "order", id: orderId });
  if (!order) {
    throw new Error("missing order");
  }
  await commitDocument(
    "order",
    orderId,
    { ...order.doc, paymentStatus: "unpaid" },
    { ctx: context },
  );
  await expect(claimMarketplaceDispatch({ orderId, sellerId: "a" })).rejects.toThrow();
}, 20_000);

it("rolls back a fulfillment record with the surrounding transaction", async () => {
  const orderId = await paidOrder();
  const input = {
    orderId,
    sellerId: "a",
    actor: "staff-a",
    expectedRevision: 0,
    evidenceRevision: "v1",
    units: [{ lineId: "sand", quantity: 2 }],
  };
  const storage = await getStorage();
  await expect(
    storage.transaction(async (transaction) => {
      await recordMarketplaceFulfillment(input, transaction);
      throw new Error("interrupted");
    }),
  ).rejects.toThrow("interrupted");
  expect(
    (await listAs(context, { collection: "marketplace_fulfillment_ledger" })).items,
  ).toHaveLength(0);
  expect(await claimMarketplaceDispatch({ orderId, sellerId: "a" })).toEqual({
    status: "ineligible",
  });
}, 20_000);

it("requires an explicit scoped staff grant and resolves evidence in the server transaction", async () => {
  const orderId = await paidOrder();
  const input = { orderId, sellerId: "a", expectedRevision: 0 };
  const call = (
    token: string | undefined,
    body: typeof input & { units?: Array<{ lineId: string; quantity: number }> } = input,
  ) => op("tancommerceRecordSellerFulfillment", { token, input: body, method: "POST" });
  for (const token of [undefined, owner, editor, staff]) {
    expect((await call(token)).status).not.toBe(200);
  }
  let typedDenied = false;
  try {
    await typedClient(owner).call("tancommerceRecordSellerFulfillment", input);
  } catch {
    typedDenied = true;
  }
  expect(typedDenied).toBe(true);
  expect(fulfillmentEvidence).not.toHaveBeenCalled();
  fulfillmentGrant.mockImplementation(async (value) => {
    return (
      value.session.user?.id === "grantedStaff" &&
      value.orderId === orderId &&
      value.sellerId === "a" &&
      value.action === "record"
    );
  });
  fulfillmentEvidence.mockResolvedValue({
    evidenceRevision: "host-v1",
    units: [{ lineId: "sand", quantity: 2 }],
  });
  expect((await call(grantedStaff, { ...input, sellerId: "b" })).status).not.toBe(200);
  expect(
    (await call(grantedStaff, { ...input, units: [{ lineId: "sand", quantity: 2 }] })).status,
  ).not.toBe(200);
  expect(
    await typedClient(grantedStaff).call("tancommerceRecordSellerFulfillment", input),
  ).toMatchObject({ status: "fulfilled", revision: 1 });
  expect(fulfillmentEvidence).toHaveBeenCalledOnce();
  expect(fulfillmentEvidence.mock.calls[0]?.[0]).toMatchObject({
    orderId,
    sellerId: "a",
    transaction: expect.any(Object),
  });
  expect(await claimMarketplaceDispatch({ orderId, sellerId: "a" })).toMatchObject({
    status: "claimed",
  });
  expect(
    (
      await op("tancommerceRevokeSellerFulfillment", {
        token: grantedStaff,
        input: { ...input, expectedRevision: 1 },
        method: "POST",
      })
    ).status,
  ).not.toBe(200);
  fulfillmentGrant.mockResolvedValue(true);
  const response = await op("tancommerceRevokeSellerFulfillment", {
    token: grantedStaff,
    input: { ...input, expectedRevision: 1 },
    method: "POST",
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    result: { status: "revoked", revision: 2, reconciliationRequired: true },
  });
}, 20_000);

it("denies cross-origin mutation and leaves no record when host evidence fails", async () => {
  const orderId = await paidOrder();
  fulfillmentGrant.mockResolvedValue(true);
  fulfillmentEvidence.mockRejectedValue(new Error("sensitive-host-detail"));
  const input = { orderId, sellerId: "a", expectedRevision: 0 };
  const crossOrigin = await op("tancommerceRecordSellerFulfillment", {
    token: grantedStaff,
    input,
    method: "POST",
    requestOrigin: "https://attacker.example",
  });
  expect(crossOrigin.status).not.toBe(200);
  expect(fulfillmentEvidence).not.toHaveBeenCalled();
  const response = await op("tancommerceRecordSellerFulfillment", {
    token: grantedStaff,
    input,
    method: "POST",
  });
  expect(response.status).not.toBe(200);
  expect(await response.text()).not.toContain("sensitive-host-detail");
  expect(
    (await listAs(context, { collection: "marketplace_fulfillment_ledger" })).items,
  ).toHaveLength(0);
}, 20_000);

it("does not register or execute fulfillment operations for agents", async () => {
  const operations = marketplaceFulfillmentOps({
    authorize: async () => true,
    resolveEvidence: async () => null,
  });
  expect(operations.every((operation) => !operation.agent)).toBe(true);
  expect(
    createCartOps("tancommerce", () => null, true).some(
      (operation) => operation.name === "tancommerceRecordSellerFulfillment",
    ),
  ).toBe(false);
  const ctx: CmsOpContext = {
    actor: "mcp",
    request: new Request(origin),
    access: publicContext(),
    session: {
      isAuthenticated: true,
      isAdmin: true,
      role: "admin",
      user: { id: "admin" },
      permissions: [],
    },
  };
  await expect(
    operations[0].run({ orderId: "order", sellerId: "seller", expectedRevision: 0 }, ctx),
  ).rejects.toThrow("access");
});
