import { z } from "zod";
import type { CheckoutQuote } from "./types.ts";
import { projectUcpCart } from "./ucp-cart-projection.ts";

const httpsUrl = z.url().refine((value) => {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.hash;
  } catch {
    return false;
  }
});
const inputSchema = z.strictObject({
  id: z.string().min(1).max(256),
  storeOrigin: httpsUrl,
  continueUrl: httpsUrl,
  links: z
    .array(
      z.strictObject({
        type: z.enum([
          "privacy_policy",
          "terms_of_service",
          "refund_policy",
          "shipping_policy",
          "faq",
        ]),
        url: httpsUrl,
      }),
    )
    .min(2)
    .max(20),
  expiresAt: z.iso.datetime().optional(),
});

/**
 * Format a host-authorized, store-only checkout handoff. The host must create
 * and bind the private checkout session and continuation URL before calling.
 */
export function projectUcpCheckoutHandoff(input: {
  id: string;
  quote: CheckoutQuote;
  titles: Readonly<Record<string, string>>;
  storeOrigin: string;
  continueUrl: string;
  links: Array<{
    type: "privacy_policy" | "terms_of_service" | "refund_policy" | "shipping_policy" | "faq";
    url: string;
  }>;
  expiresAt?: string;
}) {
  const { quote, titles, ...handoff } = input;
  const parsed = inputSchema.safeParse(handoff);
  if (!parsed.success) {
    return { status: "unsupported_handoff" } as const;
  }
  const { id, storeOrigin, continueUrl, links, expiresAt } = parsed.data;
  const origin = new URL(storeOrigin);
  if (
    origin.pathname !== "/" ||
    origin.search ||
    new URL(continueUrl).origin !== origin.origin ||
    !links.some((link) => link.type === "privacy_policy") ||
    !links.some((link) => link.type === "terms_of_service")
  ) {
    return { status: "unsupported_handoff" } as const;
  }
  const projection = projectUcpCart({ id, quote, titles });
  if (projection.status !== "projected") {
    return { status: "unsupported_handoff" } as const;
  }
  const { currency, line_items, totals } = projection.cart;
  return {
    status: "projected",
    checkout: {
      ucp: {
        version: "2026-04-08",
        status: "success",
        capabilities: { "dev.ucp.shopping.checkout": [{ version: "2026-04-08" }] },
        payment_handlers: {},
      },
      id,
      currency,
      line_items,
      totals,
      status: "requires_escalation",
      messages: [
        {
          type: "error",
          code: "buyer_review_required",
          content: "Continue to the store to review and pay.",
          severity: "requires_buyer_review",
        },
      ],
      links,
      continue_url: continueUrl,
      ...(expiresAt ? { expires_at: expiresAt } : null),
    },
  } as const;
}
