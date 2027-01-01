import { expect, it } from "vite-plus/test";
import { buildCustomerEmailPreview } from "../src/customer-email-preview.ts";

it("previews merchant subject and additional text with a synthetic order number", () => {
  expect(
    buildCustomerEmailPreview("customerOrderRefund", {
      subject: "Refund update for {order_number}",
      additionalContent: "Keep this for your records.",
    }),
  ).toEqual({
    subject: "Refund update for TC-SAMPLE-1042",
    text: "A refund was recorded for order TC-SAMPLE-1042. Contact the store if you have questions about this refund.\n\nKeep this for your records.",
    orderNumber: "TC-SAMPLE-1042",
  });
});

it("uses generated defaults when the configured subject and additional text are empty", () => {
  expect(
    buildCustomerEmailPreview("customerBackorder", { subject: "", additionalContent: "" }),
  ).toMatchObject({ subject: "Backorder update for order TC-SAMPLE-1042" });
});

it("previews order details with its synthetic order number", () => {
  expect(
    buildCustomerEmailPreview("customerOrderDetails", {
      subject: "Details for {order_number}",
      additionalContent: "Questions? Reply to this email.",
    }),
  ).toMatchObject({
    subject: "Details for TC-SAMPLE-1042",
    text: expect.stringContaining("Questions? Reply to this email."),
  });
});
