import assert from "node:assert/strict";
import test from "node:test";
import { planWooDownloadEntitlements } from "./migration-download-entitlements.mjs";
import { reconcileWooDownloadEntitlements } from "./reconcile-download-entitlements.mjs";

const orderId = `checkout-${"b".repeat(64)}`;
const manifest = {
  woocommerceVersion: "11.4.2",
  permissions: [
    {
      permissionId: 5,
      sourceOrderId: 12,
      sourceCustomerId: 7,
      active: true,
      ownerVerified: true,
      filePresent: true,
      productId: 31,
      downloadId: "woo-manual",
      fileName: "Manual.pdf",
      downloadsRemaining: "2",
      downloadCount: 1,
      accessExpiresAt: "2027-04-01T00:00:00.000Z",
    },
  ],
  orders: [
    {
      sourceOrderId: 12,
      sourceCustomerId: 7,
      targetOrderId: orderId,
      ownerVerified: true,
      ownerEvidenceRef: "ownership-12",
      status: "fulfilled",
      paymentStatus: "paid",
      amount: 3500,
      refundedAmount: 0,
    },
  ],
  assets: [
    {
      sourceProductId: 31,
      downloadId: "woo-manual",
      targetProductId: "product-manual",
      targetVariantId: "variant-manual",
      assetId: "private-asset-31",
      quantity: 1,
    },
  ],
};

function fixture() {
  const plan = planWooDownloadEntitlements(manifest);
  const grant = plan.grants[0];
  return {
    manifest,
    orderMappings: [{ sourceOrderId: 12, sourceStatus: "completed", targetOrderId: orderId }],
    customerMappings: [{ sourceId: 7, targetId: "customer-7" }],
    sourceOrders: [
      { id: 12, customer_id: 7, status: "completed", currency: "USD", total: "35.00" },
    ],
    targetOrders: [
      {
        orderId,
        status: "fulfilled",
        paymentStatus: "paid",
        currency: "USD",
        amount: 3500,
        refundedAmount: 0,
        downloadSnapshot: plan.orderSnapshots[0].downloadSnapshot,
      },
    ],
    targetOrderBindings: [
      {
        sourceOrderId: 12,
        targetOrderId: orderId,
        targetCustomerId: "customer-7",
        evidenceRef: "ownership-12",
      },
    ],
    targetGrants: [{ id: grant.id, doc: grant.data }],
    currencyDecimals: { USD: 2 },
  };
}

void test("reconciles exact historical grants, order ownership and order snapshots", () => {
  const report = reconcileWooDownloadEntitlements(fixture());
  assert.deepEqual(report, {
    referenceVersion: "11.4.2",
    matches: true,
    counts: { sourceOrders: 1, sourceGrants: 1, observedGrants: 1, orderSnapshots: 1 },
    reasons: [],
    canCutOver: false,
  });
});

void test("rejects a changed owner, source order, payment state or amount", () => {
  for (const change of [
    (input) => (input.targetOrderBindings[0].targetCustomerId = "other-customer"),
    (input) => (input.sourceOrders[0].customer_id = 8),
    (input) => (input.sourceOrders[0].total = "34.99"),
    (input) => (input.orderMappings[0].sourceStatus = "cancelled"),
    (input) => (input.targetOrders[0].paymentStatus = "refunded"),
    (input) => (input.targetOrders[0].amount = 3400),
  ]) {
    const input = fixture();
    change(input);
    assert.equal(reconcileWooDownloadEntitlements(input).matches, false);
  }
});

void test("rejects changed or extra active grants, changed snapshots and duplicate identities", () => {
  const cases = [
    (input) => (input.targetGrants[0].doc.downloadCount = 0),
    (input) => (input.targetGrants[0].doc.published = true),
    (input) => (input.targetGrants[0].doc.revokedAt = "2027-01-01T00:00:00.000Z"),
    (input) => (input.targetOrders[0].downloadSnapshot[0].downloadLimit = 7),
    (input) => input.targetGrants.push(input.targetGrants[0]),
    (input) => input.targetOrders.push(input.targetOrders[0]),
  ];
  for (const change of cases) {
    const input = fixture();
    change(input);
    assert.equal(reconcileWooDownloadEntitlements(input).matches, false);
  }
});

void test("returns redacted evidence counts and never authorizes cutover", () => {
  const report = reconcileWooDownloadEntitlements(fixture());
  assert.equal(report.canCutOver, false);
  assert.doesNotMatch(JSON.stringify(report), /customer-7|ownership-12|Manual\.pdf|private-asset/);
});
