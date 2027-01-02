import assert from "node:assert/strict";
import test from "node:test";
import { planWooDownloadEntitlements } from "./migration-download-entitlements.mjs";

const orderId = `checkout-${"a".repeat(64)}`;
const permission = {
  permissionId: 501,
  sourceOrderId: 41,
  sourceCustomerId: 9,
  active: true,
  ownerVerified: true,
  filePresent: true,
  productId: 77,
  downloadId: "woo-file-1",
  fileName: "Manual.pdf",
  downloadsRemaining: "2",
  downloadCount: 3,
  accessExpiresAt: "2027-03-01T00:00:00.000Z",
};
const order = {
  sourceOrderId: 41,
  sourceCustomerId: 9,
  targetOrderId: orderId,
  ownerVerified: true,
  ownerEvidenceRef: "reviewed-order-41",
  status: "fulfilled",
  paymentStatus: "paid",
  amount: 5000,
  refundedAmount: 0,
};
const asset = {
  sourceProductId: 77,
  downloadId: "woo-file-1",
  targetProductId: "product-manual",
  targetVariantId: "variant-manual",
  assetId: "media-private-391",
  quantity: 1,
};
const plan = (changes = {}) =>
  planWooDownloadEntitlements({
    woocommerceVersion: "11.4.2",
    permissions: [permission],
    orders: [order],
    assets: [asset],
    ...changes,
  });

void test("plans a private historical grant with exact consumed and remaining count", () => {
  const report = plan();
  assert.equal(report.readyForReview, true);
  assert.equal(report.referenceVersion, "11.4.2");
  assert.equal(report.canCutOver, false);
  assert.equal(report.grants.length, 1);
  assert.equal(report.grants[0].data.downloadLimit, 5);
  assert.equal(report.grants[0].data.downloadCount, 3);
  assert.equal(report.grants[0].data.expiresAt, permission.accessExpiresAt);
  assert.equal(report.grants[0].data.published, false);
  assert.equal(Object.hasOwn(report.grants[0].data, "sourcePermissionId"), false);
  assert.deepEqual(report.orderSnapshots[0].downloadSnapshot, [
    {
      productId: asset.targetProductId,
      variantId: asset.targetVariantId,
      quantity: 1,
      files: [{ assetId: asset.assetId, name: permission.fileName }],
      downloadLimit: 5,
      expiryDays: 0,
    },
  ]);
  assert.equal(report.grants[0].id, plan().grants[0].id);
});

void test("groups same-line files only when settings agree and preserves unlimited grants", () => {
  const secondPermission = {
    ...permission,
    permissionId: 502,
    downloadId: "woo-file-2",
    fileName: "Appendix.pdf",
    downloadsRemaining: "2",
    downloadCount: 3,
    accessExpiresAt: null,
  };
  const secondAsset = { ...asset, downloadId: "woo-file-2", assetId: "media-private-392" };
  const report = plan({
    permissions: [permission, secondPermission],
    assets: [asset, secondAsset],
  });
  assert.equal(report.grants[1].data.downloadLimit, 5);
  assert.equal(report.orderSnapshots.length, 1);
  assert.equal(report.orderSnapshots[0].downloadSnapshot[0].files.length, 2);
  const unlimited = plan({
    permissions: [{ ...secondPermission, downloadsRemaining: "", downloadCount: 0 }],
    assets: [secondAsset],
  });
  assert.equal(unlimited.grants[0].data.downloadLimit, 0);
  assert.throws(
    () =>
      plan({
        permissions: [permission, { ...secondPermission, downloadsRemaining: "1" }],
        assets: [asset, secondAsset],
      }),
    /Conflicting download settings/,
  );
});

void test("rejects missing ownership, guest identity, inactive, missing-file and refunded orders", () => {
  for (const changed of [
    { permissions: [{ ...permission, ownerVerified: false }] },
    { permissions: [{ ...permission, sourceCustomerId: 0 }] },
    { permissions: [{ ...permission, active: false }] },
    { permissions: [{ ...permission, filePresent: false }] },
    { orders: [{ ...order, refundedAmount: 5000 }] },
    { orders: [{ ...order, paymentStatus: "unpaid" }] },
    { orders: [{ ...order, sourceCustomerId: 10 }] },
    { orders: [{ ...order, ownerEvidenceRef: "customer@example.test" }] },
  ]) {
    assert.throws(() => plan(changed));
  }
});

void test("rejects URL-shaped source or target identifiers, duplicates and unsupported source versions", () => {
  for (const changed of [
    { permissions: [{ ...permission, downloadId: "https://source.test/file" }] },
    { assets: [{ ...asset, assetId: "https://public.test/file" }] },
    { permissions: [permission, permission] },
    { assets: [asset, asset] },
    { woocommerceVersion: "11.5.0" },
  ]) {
    assert.throws(() => plan(changed));
  }
});

void test("fails closed on inconsistent order, variant quantity and malformed counts", () => {
  for (const changed of [
    { orders: [{ ...order, targetOrderId: "order-41" }] },
    { assets: [{ ...asset, quantity: 0 }] },
    { permissions: [{ ...permission, downloadsRemaining: "-1" }] },
    { permissions: [{ ...permission, downloadCount: 100_001 }] },
    { permissions: [{ ...permission, accessExpiresAt: "tomorrow" }] },
  ]) {
    assert.throws(() => plan(changed));
  }
});

void test("does not include source access URLs or source customer identity in the report", () => {
  const report = plan();
  const serialized = JSON.stringify(report);
  assert.equal(serialized.includes("sourceCustomerId"), false);
  assert.equal(serialized.includes("download_url"), false);
  assert.equal(serialized.includes("order_key"), false);
});
