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
