import { expect, it } from "vite-plus/test";
import { serializeOrderSummariesCsv } from "../src/order-summary-csv.ts";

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
