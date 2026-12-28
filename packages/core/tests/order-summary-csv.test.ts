import { expect, it } from "vite-plus/test";
import { serializeOrderLinesCsv, serializeOrderSummariesCsv } from "../src/order-summary-csv.ts";

it("escapes spreadsheet formulas and CSV delimiters in order numbers", () => {
  const csv = serializeOrderSummariesCsv([
    {
      orderId: "private-id",
      orderNumber: ' =HYPERLINK("bad", "x")',
      status: "processing",
      paymentStatus: "paid",
      fulfillmentStatus: "ready",
      currency: "USD",
      amount: 1234,
      refundedAmount: 0,
      itemCount: 2,
    },
  ]);
  expect(csv).toContain('"\' =HYPERLINK(""bad"", ""x"")",processing,paid,ready,USD,1234,0,2\r\n');
  expect(csv).not.toContain("private-id");
});

it("escapes line identifiers and excludes private order fields", () => {
  const csv = serializeOrderLinesCsv([
    {
      orderId: "private-id",
      orderNumber: "TC-1",
      status: "processing",
      paymentStatus: "paid",
      fulfillmentStatus: "ready",
      currency: "USD",
      amount: 200,
      refundedAmount: 0,
      itemCount: 2,
      customerEmail: "private@example.com",
      costTotal: 50,
      refundedCostTotal: 0,
      refundMethod: "manual_offline",
      items: [
        {
          variantId: "=unsafe,variant",
          quantity: 2,
          refundedQuantity: 1,
          unitAmount: 100,
          costAmount: 50,
          refundedCostAmount: 25,
        },
      ],
    },
  ]);
  expect(csv).toContain('"\'=unsafe,variant",2,1,100\r\n');
  expect(csv).not.toMatch(/private|cost|email/i);
});
