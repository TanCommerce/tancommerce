import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const versions = new Set(["11.4.1", "11.4.2"]);
const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isSourceId = (value) => Number.isSafeInteger(value) && value > 0;
const isCount = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 100_000;
const isRef = (value, max = 512) =>
  typeof value === "string" &&
  value.length > 0 &&
  value.length <= max &&
  value === value.trim() &&
  !/[\r\n\0?#]/.test(value);
const isTargetId = (value) =>
  typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/.test(value);
const isOrderId = (value) => typeof value === "string" && /^checkout-[a-f0-9]{64}$/.test(value);
const isEvidenceRef = (value) =>
  typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
const isTimestamp = (value) =>
  typeof value === "string" &&
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) &&
  Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === value;
const pairKey = (left, right) => JSON.stringify([left, right]);
const grantId = (orderId, variantId, assetId) =>
  `download-${createHash("sha256")
    .update(JSON.stringify([orderId, variantId, assetId]))
    .digest("hex")}`;

function parseRemaining(value) {
  if (value === "") {
    return { unlimited: true, remaining: null };
  }
  if (typeof value !== "string" || !/^(?:0|[1-9]\d*)$/.test(value)) {
    return null;
  }
  const remaining = Number(value);
  return Number.isSafeInteger(remaining) && remaining <= 100_000
    ? { unlimited: false, remaining }
    : null;
}

function validPermission(row) {
  const keys = [
    "permissionId",
    "sourceOrderId",
    "sourceCustomerId",
    "active",
    "ownerVerified",
    "filePresent",
    "productId",
    "downloadId",
    "fileName",
    "downloadsRemaining",
    "downloadCount",
    "accessExpiresAt",
  ];
  return (
    isRecord(row) &&
    Object.keys(row).length === keys.length &&
    keys.every((key) => Object.hasOwn(row, key)) &&
    isSourceId(row.permissionId) &&
    isSourceId(row.sourceOrderId) &&
    Number.isSafeInteger(row.sourceCustomerId) &&
    row.sourceCustomerId > 0 &&
    row.active === true &&
    row.ownerVerified === true &&
    row.filePresent === true &&
    isSourceId(row.productId) &&
    isRef(row.downloadId, 200) &&
    isRef(row.fileName, 180) &&
    parseRemaining(row.downloadsRemaining) !== null &&
    isCount(row.downloadCount) &&
    (row.accessExpiresAt === null || isTimestamp(row.accessExpiresAt))
  );
}

function validOrderMapping(row) {
  return (
    isRecord(row) &&
    Object.keys(row).every((key) =>
      [
        "sourceOrderId",
        "sourceCustomerId",
        "targetOrderId",
        "ownerVerified",
        "ownerEvidenceRef",
        "status",
        "paymentStatus",
        "amount",
        "refundedAmount",
      ].includes(key),
    ) &&
    isSourceId(row.sourceOrderId) &&
    isSourceId(row.sourceCustomerId) &&
    isOrderId(row.targetOrderId) &&
    row.ownerVerified === true &&
    isEvidenceRef(row.ownerEvidenceRef) &&
    ["processing", "fulfilled"].includes(row.status) &&
    ["paid", "no_payment_required"].includes(row.paymentStatus) &&
    isCount(row.amount) &&
    (row.refundedAmount === undefined || row.refundedAmount === 0) &&
    (row.paymentStatus !== "no_payment_required" ||
      (row.amount === 0 && ["processing", "fulfilled"].includes(row.status)))
  );
}

function validAssetMapping(row) {
  return (
    isRecord(row) &&
    Object.keys(row).length === 6 &&
    [
      "sourceProductId",
      "downloadId",
      "targetProductId",
      "targetVariantId",
      "assetId",
      "quantity",
    ].every((key) => Object.hasOwn(row, key)) &&
    isSourceId(row.sourceProductId) &&
    isRef(row.downloadId, 200) &&
    isTargetId(row.targetProductId) &&
    isTargetId(row.targetVariantId) &&
    Number.isSafeInteger(row.quantity) &&
    row.quantity > 0 &&
    row.quantity <= 100_000 &&
    isRef(row.assetId) &&
    !/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(row.assetId)
  );
}

/** Plan private historical download grants from a redacted, reviewed WooCommerce export. */
export function planWooDownloadEntitlements(input) {
  if (
    !isRecord(input) ||
    Object.keys(input).length !== 4 ||
    !["woocommerceVersion", "permissions", "orders", "assets"].every((key) =>
      Object.hasOwn(input, key),
    ) ||
    !versions.has(input.woocommerceVersion) ||
    !Array.isArray(input.permissions) ||
    !input.permissions.length ||
    input.permissions.length > 5000 ||
    !Array.isArray(input.orders) ||
    input.orders.length > 5000 ||
    !Array.isArray(input.assets) ||
    input.assets.length > 5000
  ) {
    throw new Error("Invalid downloadable entitlement migration manifest.");
  }

  const orderMappings = new Map();
  const targetOrders = new Set();
  for (const row of input.orders) {
    if (
      !validOrderMapping(row) ||
      orderMappings.has(row.sourceOrderId) ||
      targetOrders.has(row.targetOrderId)
    ) {
      throw new Error("Invalid or duplicate entitlement order mapping.");
    }
    orderMappings.set(row.sourceOrderId, row);
    targetOrders.add(row.targetOrderId);
  }

  const assets = new Map();
  const targetAssets = new Set();
  for (const row of input.assets) {
    const key = pairKey(row?.sourceProductId, row?.downloadId);
    const targetKey = pairKey(row?.targetVariantId, row?.assetId);
    if (!validAssetMapping(row) || assets.has(key) || targetAssets.has(targetKey)) {
      throw new Error("Invalid or duplicate private asset mapping.");
    }
    assets.set(key, row);
    targetAssets.add(targetKey);
  }

  const permissions = new Set();
  const sourceGrantKeys = new Set();
  const grants = [];
  const snapshots = new Map();
  for (const row of input.permissions) {
    if (!validPermission(row) || permissions.has(row.permissionId)) {
      throw new Error("Invalid, duplicate, anonymous, or inaccessible source permission.");
    }
    permissions.add(row.permissionId);
    const order = orderMappings.get(row.sourceOrderId);
    const asset = assets.get(pairKey(row.productId, row.downloadId));
    if (!order || !asset || order.sourceCustomerId !== row.sourceCustomerId) {
      throw new Error("Missing owner-verified order or private asset mapping.");
    }
    const remaining = parseRemaining(row.downloadsRemaining);
    const downloadLimit = remaining.unlimited ? 0 : remaining.remaining + row.downloadCount;
    if (!isCount(downloadLimit) || (!remaining.unlimited && downloadLimit === 0)) {
      throw new Error("Unrepresentable historical download limit.");
    }
    const id = grantId(order.targetOrderId, asset.targetVariantId, asset.assetId);
    if (sourceGrantKeys.has(id)) {
      throw new Error("Duplicate target download grant.");
    }
    sourceGrantKeys.add(id);
    const lineKey = pairKey(order.targetOrderId, asset.targetVariantId);
    const line = snapshots.get(lineKey) ?? {
      orderId: order.targetOrderId,
      productId: asset.targetProductId,
      variantId: asset.targetVariantId,
      quantity: asset.quantity,
      downloadLimit,
      expiryDays: 0,
      files: [],
    };
    if (
      line.productId !== asset.targetProductId ||
      line.quantity !== asset.quantity ||
      line.downloadLimit !== downloadLimit ||
      line.files.some((file) => file.assetId === asset.assetId)
    ) {
      throw new Error("Conflicting download settings for one target order line.");
    }
    line.files.push({ assetId: asset.assetId, name: row.fileName });
    snapshots.set(lineKey, line);
    grants.push({
      id,
      data: {
        order: order.targetOrderId,
        productId: asset.targetProductId,
        variantId: asset.targetVariantId,
        assetId: asset.assetId,
        fileName: row.fileName,
        ...(row.accessExpiresAt ? { expiresAt: row.accessExpiresAt } : null),
        downloadLimit,
        downloadCount: row.downloadCount,
        published: false,
      },
      sourcePermissionId: row.permissionId,
      ownerEvidenceRef: order.ownerEvidenceRef,
    });
  }

  const orderSnapshots = new Map();
  for (const line of snapshots.values()) {
    const current = orderSnapshots.get(line.orderId) ?? [];
    current.push({
      productId: line.productId,
      variantId: line.variantId,
      quantity: line.quantity,
      files: line.files,
      downloadLimit: line.downloadLimit,
      expiryDays: 0,
    });
    orderSnapshots.set(line.orderId, current);
  }

  return {
    referenceVersion: input.woocommerceVersion,
    readyForReview: true,
    canCutOver: false,
    grants,
    orderSnapshots: [...orderSnapshots].map(([orderId, downloadSnapshot]) => ({
      orderId,
      downloadSnapshot,
    })),
  };
}

async function main() {
  const [file, ...extra] = process.argv.slice(2);
  if (!file || extra.length) {
    throw new Error("Expected one protected manifest.");
  }
  const plan = planWooDownloadEntitlements(JSON.parse(await readFile(file, "utf8")));
  process.stdout.write(JSON.stringify(plan, null, 2) + "\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => {
    process.stderr.write("Unable to validate the historical download entitlement manifest.\n");
    process.exitCode = 2;
  });
}
