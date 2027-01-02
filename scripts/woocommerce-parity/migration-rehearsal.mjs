import { readFile, stat } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { planWooOrders } from "./migration-order-plan.mjs";
import { planWooProductCsv } from "./migration-product-csv.mjs";
import { planHistoricalRefundGroups } from "./migration-historical-refund-groups.mjs";
import { reconcileHistoricalRefunds } from "./reconcile-historical-refunds.mjs";
import { previewWooMigration } from "./migration-preview.mjs";
import { reconcileCustomers } from "./reconcile-customers.mjs";
import { reconcileOrderPayments } from "./reconcile-order-payments.mjs";
import { reconcileOrderFinancials } from "./reconcile-order-financials.mjs";
import { reconcileOrders } from "./reconcile-orders.mjs";
import { reconcileProductCsv } from "./reconcile-product-csv.mjs";
import { reconcileRefunds } from "./reconcile-refunds.mjs";
import { reconcileTaxRates } from "./reconcile-tax-rates.mjs";
import { reconcileVariableCatalog } from "./reconcile-variable-catalog.mjs";
import { reconcileWooDownloadEntitlements } from "./reconcile-download-entitlements.mjs";

const entities = [
  "products",
  "variations",
  "customers",
  "orders",
  "refunds",
  "taxRates",
  "downloadPermissions",
];
const supportedReferenceVersions = new Set(["11.4.1", "11.4.2"]);
const opaqueRef = (value) =>
  typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
const validTimestamp = (value) =>
  typeof value === "string" &&
  Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === value;
const result = (matches, counts) => ({
  status: matches ? "passed" : "blocked",
  ...(counts ? { counts } : null),
});
const empty = (values) => result(values.every((value) => Array.isArray(value) && !value.length));

const referencedProducts = (products) =>
  new Set(
    products.flatMap((product) =>
      [product.upsell_ids, product.cross_sell_ids].flatMap((ids) =>
        Array.isArray(ids) ? ids : [],
      ),
    ),
  );

const groupRows = (rows, key) => {
  const groups = new Map();
  for (const row of rows) {
    const value = key(row);
    const group = groups.get(value) ?? [];
    group.push(row);
    groups.set(value, group);
  }
  return groups;
};

/**
 * Run the existing bounded comparisons against one supplied snapshot.
 * A passing local report never authorizes cutover or authenticates evidence.
 */
export function rehearseWooMigration(input) {
  const { source, mappings, targets, productOptions, knownTaxClasses } = input ?? {};
  if (
    !opaqueRef(input?.mappingVersion) ||
    !opaqueRef(input?.sourceSnapshotRef) ||
    !supportedReferenceVersions.has(source?.woocommerceVersion) ||
    entities.some((key) => !Array.isArray(source[key]) || source[key].length > 5000) ||
    !mappings ||
    !targets ||
    !Array.isArray(mappings.variants) ||
    !Array.isArray(mappings.customers) ||
    !Array.isArray(mappings.orders) ||
    !Array.isArray(mappings.refunds) ||
    !Array.isArray(targets.products) ||
    !Array.isArray(targets.catalogBindings) ||
    !Array.isArray(targets.customers) ||
    !Array.isArray(targets.orders) ||
    !Array.isArray(targets.orderBindings) ||
    !Array.isArray(targets.payments) ||
    !Array.isArray(knownTaxClasses) ||
    [
      mappings.variants,
      mappings.customers,
      mappings.orders,
      mappings.refunds,
      targets.products,
      targets.catalogBindings,
      targets.customers,
      targets.orders,
      targets.orderBindings,
      targets.payments,
      knownTaxClasses,
    ].some((rows) => rows.length > 5000)
  ) {
    throw new Error("Invalid rehearsal manifest.");
  }

  const checks = {};
  const run = (name, check) => {
    try {
      checks[name] = check();
    } catch {
      checks[name] = { status: "blocked", reason: "invalid_or_unsupported_input" };
    }
  };

  run("sourceIdentityAndMoney", () => {
    const preview = previewWooMigration(source);
    const counts = Object.fromEntries(
      Object.entries(preview.counts).map(([key, value]) => [key, value]),
    );
    return result(
      entities.some((key) => source[key].length > 0) &&
        Object.values(counts).every((count) => count.unmapped === 0) &&
        JSON.stringify(preview.sourceMoney) === JSON.stringify(preview.plannedMoney),
      counts,
    );
  });

  const simpleProducts = source.products.filter((product) => product?.type === "simple");
  const variableProducts = source.products.filter((product) => product?.type === "variable");
  const simpleReferences = referencedProducts(simpleProducts);
  const variableReferences = referencedProducts(variableProducts);
  const simpleLinkedProducts = variableProducts
    .filter((product) => simpleReferences.has(product.id))
    .map(({ id, type, status, sku }) => ({ id, type, status, sku }));
  const reviewedSimpleLinks = () => {
    const bindingsByProduct = groupRows(
      targets.catalogBindings.filter((binding) => (binding?.variationId ?? 0) === 0),
      (binding) => binding?.productId,
    );
    const exportsByProduct = groupRows(
      targets.products.flatMap((response) => (response?.result ?? response).bindings ?? []),
      (row) => row?.productId,
    );
    return simpleProducts
      .filter((product) => variableReferences.has(product.id))
      .map(({ id, type, status, sku }) => {
        const bindings = bindingsByProduct.get(id) ?? [];
        const binding = bindings[0];
        const matches = exportsByProduct.get(binding?.targetProductId) ?? [];
        if (
          type !== "simple" ||
          status !== "publish" ||
          bindings.length !== 1 ||
          !opaqueRef(binding?.targetProductId) ||
          binding.sku !== sku ||
          matches.length !== 1 ||
          matches[0].variantId !== binding.targetVariantId ||
          matches[0].sku !== sku
        ) {
          throw new Error("Unverified linked simple product.");
        }
        return { id, type, status, sku, targetProductId: binding.targetProductId };
      });
  };
  let variableReport;
  run("products", () => {
    if (!simpleProducts.length) {
      return empty([targets.products]);
    }
    const plan = planWooProductCsv(
      {
        ...source,
        products: simpleProducts,
        linkedProducts: simpleLinkedProducts,
      },
      productOptions,
    );
    if (!plan.csv) {
      return { status: "blocked", reason: "unmapped_products" };
    }
    const report = reconcileProductCsv(plan.csv, targets.products);
    return result(report.reconciled, report.counts);
  });
  run("variations", () => {
    if (!variableProducts.length) {
      return result(!source.variations.length);
    }
    const bundle = input.variableCatalog;
    if (
      !bundle ||
      bundle.options?.currency !== productOptions?.currency ||
      bundle.options?.priceBasis !== productOptions?.priceBasis
    ) {
      return { status: "blocked", reason: "variable_catalog_evidence_required" };
    }
    variableReport = reconcileVariableCatalog({
      source: { ...source, products: variableProducts, linkedProducts: reviewedSimpleLinks() },
      mappings: bundle.mappings,
      options: bundle.options,
      targets: bundle.targets,
    });
    return result(variableReport.reconciled, variableReport.counts);
  });
  run("catalogBindings", () => {
    if (variableProducts.length && !variableReport?.reconciled) {
      return { status: "blocked", reason: "variable_catalog_unverified" };
    }
    if (new Set(source.products.map((product) => product.slug)).size !== source.products.length) {
      return { status: "blocked", reason: "duplicate_catalog_slug" };
    }
    const expected = new Map();
    const add = (productId, variationId, sku, targetVariantId) => {
      const key = productId + ":" + variationId;
      if (expected.has(key) || !opaqueRef(targetVariantId)) {
        return false;
      }
      expected.set(key, { sku, targetVariantId });
      return true;
    };
    const mapped = new Map();
    const targetIds = new Set();
    for (const row of mappings.variants) {
      const key = row?.productId + ":" + row?.variationId;
      if (
        !Number.isSafeInteger(row?.productId) ||
        !Number.isSafeInteger(row?.variationId) ||
        row.variationId < 0 ||
        !opaqueRef(row.targetVariantId) ||
        mapped.has(key) ||
        targetIds.has(row.targetVariantId)
      ) {
        return { status: "blocked", reason: "invalid_catalog_mapping" };
      }
      mapped.set(key, row.targetVariantId);
      targetIds.add(row.targetVariantId);
    }
    for (const product of simpleProducts) {
      const id = mapped.get(product.id + ":0");
      if (!add(product.id, 0, product.sku, id)) {
        return { status: "blocked", reason: "invalid_catalog_mapping" };
      }
    }
    if (variableProducts.length) {
      for (const product of input.variableCatalog.targets.products) {
        for (const variant of product.variants) {
          const sourceVariant = source.variations.find(
            (row) => row.parentId === product.sourceId && row.data?.id === variant.sourceId,
          );
          if (
            !sourceVariant ||
            !add(product.sourceId, variant.sourceId, sourceVariant.data.sku, variant.variantId)
          ) {
            return { status: "blocked", reason: "invalid_catalog_mapping" };
          }
        }
      }
    }
    if (
      expected.size !== mapped.size ||
      [...expected].some(([key, value]) => mapped.get(key) !== value.targetVariantId)
    ) {
      return { status: "blocked", reason: "invalid_catalog_mapping" };
    }
    const observed = new Set();
    for (const binding of targets.catalogBindings) {
      const key = binding?.productId + ":" + (binding?.variationId ?? 0);
      const match = expected.get(key);
      if (
        !opaqueRef(binding?.evidenceRef) ||
        !validTimestamp(binding.observedAt) ||
        observed.has(key) ||
        !match ||
        binding.sku !== match.sku ||
        binding.targetVariantId !== match.targetVariantId
      ) {
        return { status: "blocked", reason: "catalog_binding_mismatch" };
      }
      observed.add(key);
    }
    return result(observed.size === expected.size, {
      source: expected.size,
      observed: observed.size,
    });
  });
  run("taxRates", () => {
    if (!source.taxRates.length) {
      return result(targets.taxRates === null);
    }
    const report = reconcileTaxRates(source, knownTaxClasses, targets.taxRates);
    return result(report.reconciled, report.counts);
  });
  run("customers", () => {
    const report = reconcileCustomers(source, mappings, targets.customers);
    return result(report.matches, report.counts);
  });

  let orderPlan;
  let historicalReport;
  let historicalOrders = [];
  let regularSource = source;
  let regularMappings = mappings;
  let regularTargets = targets.orders;
  if (input.historicalRefunds !== undefined) {
    run("historicalRefunds", () => {
      const refundedIds = new Set(
        source.orders
          .filter((order) => Array.isArray(order.refunds) && order.refunds.length)
          .map((order) => order.id),
      );
      const orderIds = new Set(source.orders.map((order) => order.id));
      const mappedIds = new Set(mappings.orders.map((order) => order.sourceOrderId));
      const targetIds = new Set(mappings.orders.map((order) => order.targetOrderId));
      const historicalReferences = new Set(
        [
          ...(input.historicalRefunds.payments ?? []),
          ...(input.historicalRefunds.refundObservations ?? []),
        ].map((observation) => observation?.reference),
      );
      if (
        !refundedIds.size ||
        orderIds.size !== source.orders.length ||
        mappedIds.size !== mappings.orders.length ||
        targetIds.size !== mappings.orders.length ||
        targets.payments.some(
          (payment) => payment.kind === "provider" && historicalReferences.has(payment.reference),
        ) ||
        mappings.orders.some((order) => !orderIds.has(order.sourceOrderId)) ||
        refundedIds.size !== mappings.refunds.length ||
        mappings.refunds.some(
          (order) =>
            !refundedIds.has(order.sourceOrderId) ||
            !mappings.orders.some(
              (mapping) =>
                mapping.sourceOrderId === order.sourceOrderId &&
                mapping.targetOrderId === order.targetOrderId,
            ),
        )
      ) {
        return { status: "blocked", reason: "historical_refund_scope_mismatch" };
      }
      const historicalTargetIds = new Set(mappings.refunds.map((order) => order.targetOrderId));
      regularSource = {
        ...source,
        orders: source.orders.filter((order) => !refundedIds.has(order.id)),
        refunds: [],
      };
      regularMappings = {
        ...mappings,
        orders: mappings.orders.filter((order) => !refundedIds.has(order.sourceOrderId)),
        refunds: [],
      };
      regularTargets = targets.orders.filter((order) => !historicalTargetIds.has(order.orderId));
      const historicalSource = {
        ...source,
        orders: source.orders.filter((order) => refundedIds.has(order.id)),
      };
      const manifest = { ...input.historicalRefunds, source: historicalSource, mappings };
      const groups = planHistoricalRefundGroups(manifest);
      historicalReport = reconcileHistoricalRefunds({
        manifest,
        mappings: mappings.refunds,
        targets: {
          orders: targets.orders.filter((order) => historicalTargetIds.has(order.orderId)),
          migrationEvidence: targets.historicalOrderEvidence,
        },
      });
      if (historicalReport.matches) {
        historicalOrders = groups
          .flatMap(({ plan }) => plan.request.orders)
          .map((order) => ({
            sourceOrderId: order.sourceId,
            customerId: order.account?.targetCustomerId ?? null,
          }));
      }
      return result(historicalReport.matches, {
        source: refundedIds.size,
        matched: historicalReport.matched,
      });
    });
  }
  run("orderFinancials", () => {
    if (input.orderFinancialEvidence === undefined) {
      return { status: "not_requested" };
    }
    const report = reconcileOrderFinancials({
      source: regularSource,
      mappings: regularMappings,
      targets: input.orderFinancialEvidence,
    });
    return result(report.matches, {
      source: source.orders.length,
      matched: report.rows.filter((row) => !row.differences.length).length,
    });
  });
  run("orders", () => {
    if (input.historicalRefunds !== undefined && !historicalReport?.matches) {
      return result(false);
    }
    if (!regularSource.orders.length) {
      const valid = empty([regularMappings.orders, regularTargets]);
      if (input.historicalRefunds !== undefined && valid.status === "passed") {
        orderPlan = { orders: [] };
      }
      return valid;
    }
    orderPlan = planWooOrders(regularSource, regularMappings, {
      financialEvidence: input.orderFinancialEvidence,
    });
    if (!orderPlan.orders) {
      return { status: "blocked", reason: "unmapped_orders" };
    }
    const report = reconcileOrders(orderPlan, regularMappings.orders, regularTargets);
    return result(report.matches, {
      matched: report.matched + historicalOrders.length,
      source: source.orders.length,
    });
  });
  run("payments", () => {
    if (input.historicalRefunds !== undefined && !historicalReport?.matches) {
      return result(false);
    }
    if (!regularSource.orders.length) {
      return empty([targets.payments]);
    }
    if (!orderPlan?.orders) {
      return { status: "blocked", reason: "order_plan_unavailable" };
    }
    const report = reconcileOrderPayments(
      orderPlan,
      regularMappings.orders,
      regularTargets,
      targets.payments,
    );
    return result(report.matches, { matched: report.matched, source: regularSource.orders.length });
  });
  run("orderOwnership", () => {
    if (!source.orders.length) {
      return empty([targets.orderBindings]);
    }
    if (!orderPlan?.orders) {
      return { status: "blocked", reason: "order_plan_unavailable" };
    }
    const expected = new Map(
      [...orderPlan.orders, ...historicalOrders].map((order) => [order.sourceOrderId, order]),
    );
    const orderMappings = new Map(mappings.orders.map((row) => [row.sourceOrderId, row]));
    const observed = new Set();
    for (const binding of targets.orderBindings) {
      const order = expected.get(binding?.sourceOrderId);
      if (
        !order ||
        observed.has(binding.sourceOrderId) ||
        !opaqueRef(binding.evidenceRef) ||
        !validTimestamp(binding.observedAt) ||
        binding.targetOrderId !== orderMappings.get(binding.sourceOrderId)?.targetOrderId ||
        binding.targetCustomerId !== order.customerId
      ) {
        return { status: "blocked", reason: "order_ownership_mismatch" };
      }
      observed.add(binding.sourceOrderId);
    }
    return result(observed.size === expected.size, {
      source: expected.size,
      observed: observed.size,
    });
  });
  run("downloadEntitlements", () => {
    if (!source.downloadPermissions.length && input.downloadEntitlements === undefined) {
      return { status: "not_requested" };
    }
    if (!source.downloadPermissions.length || !input.downloadEntitlements) {
      return { status: "blocked", reason: "entitlement_source_or_mapping_incomplete" };
    }
    const report = reconcileWooDownloadEntitlements({
      manifest: {
        woocommerceVersion: source.woocommerceVersion,
        permissions: source.downloadPermissions,
        orders: input.downloadEntitlements.orders,
        assets: input.downloadEntitlements.assets,
      },
      orderMappings: mappings.orders,
      customerMappings: mappings.customers,
      sourceOrders: source.orders,
      targetOrders: targets.orders,
      targetOrderBindings: targets.orderBindings,
      targetGrants: targets.downloadGrants ?? [],
      currencyDecimals: source.currencyDecimals,
    });
    return result(report.matches, report.counts);
  });
  run("refunds", () => {
    if (input.historicalRefunds !== undefined) {
      return result(historicalReport?.matches === true);
    }
    if (!source.refunds.length) {
      return empty([mappings.refunds]);
    }
    const orderIds = new Map();
    const targetIds = new Set();
    for (const mapping of mappings.orders) {
      if (
        !Number.isSafeInteger(mapping?.sourceOrderId) ||
        orderIds.has(mapping.sourceOrderId) ||
        !opaqueRef(mapping.targetOrderId) ||
        targetIds.has(mapping.targetOrderId)
      ) {
        return { status: "blocked", reason: "invalid_order_binding" };
      }
      orderIds.set(mapping.sourceOrderId, mapping.targetOrderId);
      targetIds.add(mapping.targetOrderId);
    }
    if (
      mappings.refunds.some(
        (mapping) => orderIds.get(mapping?.sourceOrderId) !== mapping?.targetOrderId,
      )
    ) {
      return { status: "blocked", reason: "refund_order_binding_mismatch" };
    }
    const refundTargets = targets.orders.filter((order) =>
      mappings.refunds.some((mapping) => mapping.targetOrderId === order?.orderId),
    );
    const report = reconcileRefunds(source, mappings.refunds, refundTargets);
    return result(report.matches, { source: source.refunds.length, orders: report.rows.length });
  });
  return {
    referenceVersion: source.woocommerceVersion,
    scope: "bounded-field-reconciliation",
    mappingVersion: input.mappingVersion,
    sourceSnapshotRef: input.sourceSnapshotRef,
    localChecksPassed: Object.values(checks).every((check) =>
      ["passed", "not_requested"].includes(check.status),
    ),
    canCutOver: false,
    checks,
    externalGates: [
      "source_export_completeness_and_identity_review",
      "host_authentication_and_private_access",
      "unmapped_order_fields_and_adjustments",
      "backup_restore_and_rollback",
      "provider_and_extension_verification",
      "separate_cutover_approval",
    ],
  };
}

async function main() {
  const [path, ...extra] = process.argv.slice(2);
  if (!path || extra.length || (await stat(path)).size > 32 * 1024 * 1024) {
    throw new Error("Invalid manifest path or size.");
  }
  const report = rehearseWooMigration(JSON.parse(await readFile(path, "utf8")));
  process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  if (!report.localChecksPassed) {
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => {
    process.stderr.write("Unable to validate the migration rehearsal manifest.\n");
    process.exitCode = 2;
  });
}
