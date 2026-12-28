import type { StoreOrderDetail, StoreOrderSummary } from "./order-administration.ts";

function csvCell(value: string): string {
  // Spreadsheet applications can interpret text after leading whitespace as a formula.
  const safe = /^[\s\t\r\n]*[=+@-]/u.test(value) ? "'" + value : value;
  return /[",\r\n]/u.test(safe) ? '"' + safe.replaceAll('"', '""') + '"' : safe;
}

/** Export a bounded, authorized snapshot of order summaries without customer data. */
export function serializeOrderSummariesCsv(orders: ReadonlyArray<StoreOrderSummary>): string {
  const header = [
    "Order number",
    "Order status",
    "Payment status",
    "Fulfillment status",
    "Currency",
    "Amount (minor units)",
    "Refunded amount (minor units)",
    "Item count",
  ];
  return (
    [
      header.join(","),
      ...orders.map((order) =>
        [
          order.orderNumber,
          order.status,
          order.paymentStatus,
          order.fulfillmentStatus,
          order.currency,
          String(order.amount),
          String(order.refundedAmount),
          String(order.itemCount),
        ]
          .map(csvCell)
          .join(","),
      ),
    ].join("\r\n") + "\r\n"
  );
}

/** Export order lines without customer details, costs or payment identifiers. */
export function serializeOrderLinesCsv(orders: ReadonlyArray<StoreOrderDetail>): string {
  const header = [
    "Order number",
    "Order status",
    "Payment status",
    "Fulfillment status",
    "Currency",
    "Order amount (minor units)",
    "Refunded amount (minor units)",
    "Variant ID",
    "Quantity",
    "Refunded quantity",
    "Unit amount (minor units)",
  ];
  const rows = orders.flatMap((order) => {
    const lines = order.items.length ? order.items : [null];
    return lines.map((item) =>
      [
        order.orderNumber,
        order.status,
        order.paymentStatus,
        order.fulfillmentStatus,
        order.currency,
        String(order.amount),
        String(order.refundedAmount),
        item?.variantId ?? "",
        item ? String(item.quantity) : "",
        item ? String(item.refundedQuantity) : "",
        item ? String(item.unitAmount) : "",
      ]
        .map(csvCell)
        .join(","),
    );
  });
  return [header.join(","), ...rows].join("\r\n") + "\r\n";
}
