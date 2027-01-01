export type CustomerEmailPreviewEvent =
  | "customerOrderConfirmation"
  | "customerOrderCompleted"
  | "customerOrderNote"
  | "customerOrderRefund"
  | "customerBackorder"
  | "customerOrderDetails";

export type CustomerEmailPreviewTemplate = {
  subject: string;
  additionalContent: string;
};

const sampleOrderNumber = "TC-SAMPLE-1042";

const samples: Record<CustomerEmailPreviewEvent, { subject: string; text: string }> = {
  customerOrderConfirmation: {
    subject: `Order confirmation for ${sampleOrderNumber}`,
    text: `We received payment for order ${sampleOrderNumber}. Keep this message for your records.`,
  },
  customerOrderCompleted: {
    subject: `Your order ${sampleOrderNumber} is complete`,
    text: `Order ${sampleOrderNumber} has been completed. Thank you for shopping with us.`,
  },
  customerOrderNote: {
    subject: "A note about your order",
    text: `A note has been added to order ${sampleOrderNumber}:\n\nYour parcel is ready for collection.`,
  },
  customerOrderRefund: {
    subject: `Refund for order ${sampleOrderNumber}`,
    text: `A refund was recorded for order ${sampleOrderNumber}. Contact the store if you have questions about this refund.`,
  },
  customerBackorder: {
    subject: `Backorder update for order ${sampleOrderNumber}`,
    text: `Some items in order ${sampleOrderNumber} are on backorder:\n\n- 1 × Sample mug\n\nThese quantities are recorded as backordered. This notice does not provide an estimated dispatch date.`,
  },
  customerOrderDetails: {
    subject: `Order details for ${sampleOrderNumber}`,
    text: `Order ${sampleOrderNumber}\n\nItem 1: 1 × Sample mug\nOrder total: $24.00`,
  },
};

export function buildCustomerEmailPreview(
  event: CustomerEmailPreviewEvent,
  template: CustomerEmailPreviewTemplate,
) {
  const sample = samples[event];
  const replaceOrderNumber = (value: string) =>
    value.replaceAll("{order_number}", sampleOrderNumber);
  const additionalContent = replaceOrderNumber(template.additionalContent.trim());
  return {
    subject: replaceOrderNumber(template.subject.trim()) || sample.subject,
    text: additionalContent ? `${sample.text}\n\n${additionalContent}` : sample.text,
    orderNumber: sampleOrderNumber,
  };
}
