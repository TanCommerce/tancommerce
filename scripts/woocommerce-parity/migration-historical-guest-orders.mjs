import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { planWooOrders } from "./migration-order-plan.mjs";
import { minorUnits } from "./migration-preview.mjs";

const validKey = (value) =>
  typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
const email = (value) =>
  typeof value === "string" && value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);

function emptyFields(value, allowed = []) {
  if (value === undefined || value === null) {
    return true;
  }
  if (typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  return Object.entries(value).every(
    ([key, field]) =>
      allowed.includes(key) ||
      field === "" ||
      field === null ||
      field === undefined ||
      field === false ||
      field === 0,
  );
}

function utc(value) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z?$/.test(value)) {
    return null;
  }
  const normalized = value.endsWith("Z") ? value : value + "Z";
  const date = new Date(normalized);
  if (!Number.isFinite(date.getTime())) {
    return null;
  }
  const canonical = date.toISOString();
  const expected = normalized.includes(".") ? normalized : normalized.replace("Z", ".000Z");
  return canonical === expected ? canonical : null;
}

/** Prepare only unpaid, unadjusted guest orders for the authorized native importer. */
function planHistoricalOrders({ source, mappings, sourceKey, accountOwners }, accountMode) {
  if (!validKey(sourceKey) || !Array.isArray(source?.orders) || source.orders.length > 100) {
    throw new Error("Expected a bounded source and stable source key.");
  }
  const owners = new Map();
  if (accountMode) {
    if (!Array.isArray(accountOwners)) {
      throw new Error("Explicit account ownership mappings are required.");
    }
    const targets = new Set();
    const subjects = new Set();
    for (const row of accountOwners) {
      if (
        !Number.isSafeInteger(row?.sourceCustomerId) ||
        row.sourceCustomerId < 1 ||
        typeof row.targetCustomerId !== "string" ||
        !row.targetCustomerId.length ||
        typeof row.shopperOwner !== "string" ||
        !row.shopperOwner.length ||
        row.shopperOwner.length > 512 ||
        row.shopperOwner.trim() !== row.shopperOwner ||
        owners.has(row.sourceCustomerId) ||
        targets.has(row.targetCustomerId) ||
        subjects.has(row.shopperOwner)
      ) {
        throw new Error("Invalid or duplicate account ownership mapping.");
      }
      owners.set(row.sourceCustomerId, row);
      targets.add(row.targetCustomerId);
      subjects.add(row.shopperOwner);
    }
  }
  const plan = planWooOrders(source, mappings);
  const diagnostics = [];
  const orders = [];
  if (!plan.orders) {
    return {
      referenceVersion: source.woocommerceVersion,
      canCutOver: false,
      request: null,
      diagnostics: plan.diagnostics.map((row) => ({
        sourceId: row.sourceOrderId,
        errors: row.errors,
      })),
    };
  }
  for (const [index, order] of source.orders.entries()) {
    const placedAt = utc(order.date_created_gmt);
    const customerEmail = order.billing?.email;
    const account = owners.get(order.customer_id);
    const mappedAccount = plan.orders[index].customerId;
    const validOwner = accountMode
      ? Boolean(account && account.targetCustomerId === mappedAccount)
      : order.customer_id === 0;
    const valid =
      order.status === "pending" &&
      validOwner &&
      order.prices_include_tax === false &&
      minorUnits(order.discount_tax, 2) === 0 &&
      minorUnits(order.shipping_tax, 2) === 0 &&
      (order.tax_lines === undefined ||
        (Array.isArray(order.tax_lines) && !order.tax_lines.length)) &&
      (order.number === undefined || order.number === String(order.id)) &&
      order.date_paid === null &&
      order.date_paid_gmt === null &&
      order.transaction_id === "" &&
      order.payment_method === "" &&
      order.payment_method_title === "" &&
      (order.date_completed === null || order.date_completed === undefined) &&
      (order.date_completed_gmt === null || order.date_completed_gmt === undefined) &&
      Boolean(placedAt) &&
      emptyFields(order.billing, ["email"]) &&
      emptyFields(order.shipping) &&
      (order.customer_note === undefined || order.customer_note === "") &&
      (order.meta_data === undefined ||
        (Array.isArray(order.meta_data) && !order.meta_data.length)) &&
      order.line_items.every(
        (line) =>
          line.meta_data === undefined || (Array.isArray(line.meta_data) && !line.meta_data.length),
      ) &&
      (customerEmail === undefined || customerEmail === "" || email(customerEmail));
    if (!valid) {
      diagnostics.push({
        sourceId: order.id,
        errors: [accountMode ? "unsupported_account_order" : "unsupported_guest_order"],
      });
      continue;
    }
    const mapped = plan.orders[index];
    orders.push({
      sourceId: order.id,
      ...(accountMode
        ? {
            account: {
              sourceCustomerId: order.customer_id,
              targetCustomerId: account.targetCustomerId,
              shopperOwner: account.shopperOwner,
            },
          }
        : null),
      placedAt,
      currency: mapped.currency,
      items: mapped.items,
      ...(customerEmail ? { customerEmail } : null),
    });
  }
  return {
    referenceVersion: source.woocommerceVersion,
    canCutOver: false,
    diagnostics,
    request: diagnostics.length || !orders.length ? null : { sourceKey, orders, apply: false },
  };
}

export function planHistoricalGuestOrders(input) {
  return planHistoricalOrders(input, false);
}

/** Account ownership must come from a separately reviewed host mapping. */
export function planHistoricalAccountOrders(input) {
  return planHistoricalOrders(input, true);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 3) {
      throw new Error("Expected a manifest.");
    }
    const plan = planHistoricalGuestOrders(JSON.parse(await readFile(process.argv[2], "utf8")));
    process.stdout.write(JSON.stringify(plan, null, 2) + "\n");
    if (!plan.request) {
      process.exitCode = 1;
    }
  } catch {
    process.stderr.write("Unable to validate historical guest order inputs.\n");
    process.exitCode = 2;
  }
}
