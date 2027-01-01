import { z } from "zod";

export function safeOrderNumber(value: unknown, orderId: string) {
  const parsed = z
    .string()
    .trim()
    .min(1)
    .max(200)
    .refine((candidate) => !/[\r\n]/.test(candidate))
    .safeParse(value);
  return parsed.success ? parsed.data : orderId.replaceAll(/[\r\n]+/g, " ").slice(0, 200);
}

export function orderEmailBody(text: string) {
  const escaped = text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  return { text, html: `<p>${escaped}</p>` };
}

/** Apply the supported merchant subject and plain-text content to a safe message body. */
export function applyOrderEmailTemplate(input: {
  defaultSubject: string;
  orderNumber: string;
  template: { subject: string; additionalContent: string };
  text: string;
  html?: string;
}) {
  const replaceOrderNumber = (value: string) =>
    value.replaceAll("{order_number}", input.orderNumber);
  const additionalContent = replaceOrderNumber(input.template.additionalContent);
  const text = additionalContent ? `${input.text}\n\n${additionalContent}` : input.text;
  const escaped = additionalContent
    .replaceAll("\r\n", "\n")
    .replaceAll("\r", "\n")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\n", "<br>");
  const subject = replaceOrderNumber(input.template.subject) || input.defaultSubject;
  return {
    subject,
    text,
    ...(input.html === undefined
      ? null
      : { html: additionalContent ? `${input.html}<p>${escaped}</p>` : input.html }),
  };
}
