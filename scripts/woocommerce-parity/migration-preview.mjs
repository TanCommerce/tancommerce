import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const supportedReferenceVersions = new Set(["11.4.1", "11.4.2"]);
const entities = ["products", "variations", "customers", "orders", "refunds"];
const orderStatuses = new Set([
  "pending",
  "processing",
  "on-hold",
  "completed",
  "cancelled",
  "refunded",
  "failed",
]);
const components = ["total", "discount_total", "shipping_total", "total_tax"];

function sourceId(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

function dataFor(entity, row) {
  return entity === "variations" || entity === "refunds" ? row?.data : row;
}

export function minorUnits(value, decimals) {
  if (typeof value !== "string" || value.length > 32 || !/^\d+(?:\.\d+)?$/.test(value)) {
    return null;
  }
  const [whole, fraction = ""] = value.split(".");
  if (fraction.slice(decimals).replaceAll("0", "") !== "") {
    return null;
  }
  const amount = BigInt(whole + fraction.slice(0, decimals).padEnd(decimals, "0"));
  return amount <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(amount) : null;
}

function uniqueIds(rows, getData) {
  const counts = new Map();
  for (const row of rows) {
    const id = sourceId(getData(row)?.id);
    if (id !== null) {
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }
  return counts;
}

function addMoney(totals, currency, values) {
  const entry = (totals[currency] ??= {
    total: 0,
    discount_total: 0,
    shipping_total: 0,
    total_tax: 0,
    refunds: 0,
  });
  for (const [key, amount] of Object.entries(values)) {
    const sum = entry[key] + amount;
    if (!Number.isSafeInteger(sum)) {
      throw new Error("Currency totals exceed the supported range.");
    }
    entry[key] = sum;
  }
}

/**
 * Audit identities, relationships and money in a local Woo REST snapshot.
 * This preview never writes commerce data or produces an import-ready mapping.
 */
export function previewWooMigration(snapshot) {
  if (
    !snapshot ||
    !supportedReferenceVersions.has(snapshot.woocommerceVersion) ||
    !snapshot.currencyDecimals ||
    typeof snapshot.currencyDecimals !== "object" ||
    entities.some((entity) => !Array.isArray(snapshot[entity]))
  ) {
    throw new Error(
      "Expected a WooCommerce 11.4.1 or 11.4.2 snapshot with all entity arrays and currency decimals.",
    );
  }
  const decimals = new Map();
  for (const [currency, digits] of Object.entries(snapshot.currencyDecimals)) {
    if (!/^[A-Z]{3}$/.test(currency) || !Number.isInteger(digits) || digits < 0 || digits > 6) {
      throw new Error("Invalid currency decimal configuration.");
    }
    decimals.set(currency, digits);
  }
  const report = {
    referenceVersion: snapshot.woocommerceVersion,
    scope: "identity-and-money-preview",
    canCutOver: false,
    counts: {},
    sourceMoney: {},
    plannedMoney: {},
    rows: {},
    blockers: ["full_field_mapping", "host_restore_and_provider_verification"],
  };
  const accepted = Object.fromEntries(entities.map((entity) => [entity, new Map()]));
  const addRow = (entity, id, errors) => {
    report.rows[entity].push({ id, outcome: errors.length ? "unmapped" : "planned", errors });
  };
  for (const entity of entities) {
    report.rows[entity] = [];
    report.counts[entity] = { source: snapshot[entity].length, planned: 0, unmapped: 0 };
  }
  const ids = Object.fromEntries(
    entities.map((entity) => [entity, uniqueIds(snapshot[entity], (row) => dataFor(entity, row))]),
  );
  const errorsFor = (entity, id) =>
    id === null ? ["invalid_id"] : ids[entity].get(id) !== 1 ? ["duplicate_id"] : [];
  const record = (entity, id, errors, value) => {
    addRow(entity, id, errors);
    if (errors.length === 0) {
      accepted[entity].set(id, value);
      report.counts[entity].planned++;
    } else {
      report.counts[entity].unmapped++;
    }
  };
  const skus = new Map();
  for (const product of snapshot.products) {
    if (typeof product?.sku === "string" && product.sku.trim()) {
      const sku = product.sku.trim();
      skus.set(sku, (skus.get(sku) ?? 0) + 1);
    }
  }
  for (const product of snapshot.products) {
    const id = sourceId(product?.id);
    const errors = errorsFor("products", id);
    if (!["simple", "variable"].includes(product?.type)) {
      errors.push("unsupported_product_type");
    }
    if (typeof product?.name !== "string" || !product.name.trim()) {
      errors.push("missing_name");
    }
    if (typeof product?.sku === "string" && skus.get(product.sku.trim()) > 1) {
      errors.push("duplicate_sku");
    }
    record("products", id, errors, { type: product?.type });
  }
  for (const row of snapshot.variations) {
    const id = sourceId(row?.data?.id);
    const parent = sourceId(row?.parentId);
    const errors = errorsFor("variations", id);
    if (accepted.products.get(parent)?.type !== "variable") {
      errors.push("invalid_parent");
    }
    record("variations", id, errors, { parent });
  }
  for (const customer of snapshot.customers) {
    const id = sourceId(customer?.id);
    record("customers", id, errorsFor("customers", id), {});
  }
  const refundLinks = new Map();
  for (const row of snapshot.refunds) {
    const parent = sourceId(row?.orderId);
    const id = sourceId(row?.data?.id);
    if (parent !== null && id !== null && ids.refunds.get(id) === 1) {
      if (!refundLinks.has(parent)) {
        refundLinks.set(parent, new Set());
      }
      refundLinks.get(parent).add(id);
    }
  }
  const sourceOrderCurrencies = new Map();
  for (const order of snapshot.orders) {
    const id = sourceId(order?.id);
    const errors = errorsFor("orders", id);
    const currency = order?.currency;
    const digits = decimals.get(currency);
    const money = Object.fromEntries(
      components.map((key) => [
        key,
        digits === undefined ? null : minorUnits(order?.[key], digits),
      ]),
    );
    const validMoney = Object.values(money).every((value) => value !== null);
    if (!validMoney) {
      errors.push("invalid_currency_or_amount");
    }
    if (validMoney && id !== null && ids.orders.get(id) === 1) {
      sourceOrderCurrencies.set(id, currency);
      addMoney(report.sourceMoney, currency, money);
    }
    if (!orderStatuses.has(order?.status)) {
      errors.push("unsupported_order_status");
    }
    if (
      order?.refunds !== undefined &&
      (!Array.isArray(order.refunds) ||
        order.refunds.some((refund) => !refundLinks.get(id)?.has(sourceId(refund?.id))))
    ) {
      errors.push("missing_refund_records");
    }
    if (order?.customer_id !== 0 && !accepted.customers.has(sourceId(order?.customer_id))) {
      errors.push("unknown_customer");
    }
    if (!Array.isArray(order?.line_items) || order.line_items.length === 0) {
      errors.push("missing_lines");
    } else {
      for (const line of order.line_items) {
        const product = sourceId(line?.product_id);
        const variation = line?.variation_id;
        if (
          !accepted.products.has(product) ||
          (variation !== 0 && accepted.variations.get(sourceId(variation))?.parent !== product) ||
          (accepted.products.get(product)?.type === "variable" && variation === 0) ||
          !Number.isSafeInteger(line?.quantity) ||
          line.quantity < 1
        ) {
          errors.push("invalid_line_reference_or_quantity");
          break;
        }
      }
    }
    if (errors.length === 0) {
      addMoney(report.plannedMoney, currency, money);
    }
    record("orders", id, errors, { currency, total: money.total });
  }
  const refundSums = new Map();
  for (const row of snapshot.refunds) {
    const parent = sourceId(row?.orderId);
    const currency = sourceOrderCurrencies.get(parent);
    const digits = decimals.get(currency);
    const amount = digits === undefined ? null : minorUnits(row?.data?.amount, digits);
    if (amount !== null) {
      const sum = (refundSums.get(parent) ?? 0) + amount;
      if (!Number.isSafeInteger(sum)) {
        throw new Error("Refund totals exceed the supported range.");
      }
      refundSums.set(parent, sum);
    }
  }
  for (const row of snapshot.refunds) {
    const id = sourceId(row?.data?.id);
    const parent = sourceId(row?.orderId);
    const currency = sourceOrderCurrencies.get(parent);
    const digits = decimals.get(currency);
    const amount = digits === undefined ? null : minorUnits(row?.data?.amount, digits);
    const errors = errorsFor("refunds", id);
    const order = accepted.orders.get(parent);
    if (!order) {
      errors.push("unknown_or_unmapped_order");
    }
    if (amount === null) {
      errors.push("invalid_refund_amount");
    }
    if (order && (refundSums.get(parent) ?? 0) > order.total) {
      errors.push("refunds_exceed_order");
    }
    if (amount !== null && id !== null && ids.refunds.get(id) === 1) {
      addMoney(report.sourceMoney, currency, { refunds: amount });
    }
    if (errors.length === 0) {
      addMoney(report.plannedMoney, currency, { refunds: amount });
    }
    record("refunds", id, errors, {});
  }
  if (entities.some((entity) => report.counts[entity].unmapped > 0)) {
    report.blockers.push("unmapped_records");
  }
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const input = process.argv[2]
      ? await readFile(process.argv[2], "utf8")
      : await new Promise((resolve, reject) => {
          let value = "";
          process.stdin.setEncoding("utf8");
          process.stdin.on("data", (chunk) => (value += chunk));
          process.stdin.on("end", () => resolve(value));
          process.stdin.on("error", reject);
        });
    const report = previewWooMigration(JSON.parse(input));
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
    if (report.blockers.includes("unmapped_records")) {
      process.exitCode = 1;
    }
  } catch {
    process.stderr.write("Could not validate the WooCommerce migration snapshot.\n");
    process.exitCode = 2;
  }
}
