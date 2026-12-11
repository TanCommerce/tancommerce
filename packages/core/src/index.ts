/**
 * `tancommerce` — native commerce plugin for TanStack CMS.
 *
 * Host wiring (target DX):
 *
 * ```ts
 * // cms.definition.ts
 * import { tancommerceDefinition } from 'tancommerce/definition'
 * export const definition = defineCmsDefinition({
 *   collections: [],
 *   plugins: [tancommerceDefinition],
 * })
 *
 * // cms.config.ts
 * import { tancommerce } from 'tancommerce'
 * export const cms = defineCms(definition, {
 *   blockTypes: [],
 *   plugins: [tancommerce()],
 * })
 * ```
 *
 * Secrets: Stripe keys from env (`STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`).
 * Shopper auth: host BYO via `resolveCartOwner`. CMS staff auth stays separate.
 */

import { definePlugin } from "@tanstack/cms-core";
import { cartCollection, checkoutAttemptCollection } from "./collections/index.ts";
import type { GuestOrderRecoveryOptions, TanCommerceOptions } from "./types.ts";
import {
  createTancommerceDefinition,
  tancommerceDefinition,
  TANCOMMERCE_PLUGIN_NAME,
} from "./plugin/definition.ts";
import { createTancommerceRuntime } from "./plugin/runtime.ts";

export function tancommerce(options: TanCommerceOptions = {}) {
  const definition =
    options.definition ??
    (options.id ? createTancommerceDefinition({ id: options.id }) : tancommerceDefinition);
  const hasCart = definition.collections?.some(({ name }) => name === cartCollection.name) ?? false;
  if (hasCart !== Boolean(options.resolveCartOwner)) {
    throw new Error(
      "Enable cart in the TanCommerce definition and provide resolveCartOwner together.",
    );
  }
  return definePlugin({
    definition,
    runtime: createTancommerceRuntime(
      options.resolveCartOwner && {
        name: definition.name,
        resolveOwner: options.resolveCartOwner,
        checkout: definition.collections?.some(
          ({ name }) => name === checkoutAttemptCollection.name,
        ),
        stripeCheckout: options.stripeCheckout,
        resolveShopperKind: options.resolveShopperKind,
        authorizeCheckoutRecovery: options.authorizeCheckoutRecovery,
        guestOrderRecovery: options.guestOrderRecovery,
        validationExtensions: options.validationExtensions,
      },
    ),
  });
}

export { createTancommerceDefinition, tancommerceDefinition, TANCOMMERCE_PLUGIN_NAME };

export { createTancommerceRuntime };

/** Mount on a server route that forwards the original Stripe request body. */
export async function handleStripeCheckoutWebhook(request: Request): Promise<Response> {
  const { handleStripeCheckoutWebhook } = await import("./stripe-webhook.ts");
  return handleStripeCheckoutWebhook(request);
}

export async function handleGuestOrderRecovery(
  request: Request,
  options: GuestOrderRecoveryOptions,
): Promise<Response> {
  const { handleGuestOrderRecovery } = await import("./guest-order-recovery.ts");
  return handleGuestOrderRecovery(request, options);
}
export { tancommerceCollections } from "./collections/index.ts";
export {
  privateCommerceAccess,
  publicCatalogAccess,
  staffOnlyAccess,
  STAFF_ROLES,
} from "./access.ts";

export type { Money } from "./money.ts";
export type { CheckoutOps } from "./cart.ts";
export type { CheckoutRecoveryOps } from "./checkout-recovery-ops.ts";
export {
  add,
  assertSameCurrency,
  equals,
  formatMoney,
  isZero,
  money,
  multiply,
  subtract,
  sum,
  zero,
} from "./money.ts";

export type {
  Cart,
  CartItem,
  CheckoutQuote,
  CheckoutAdjustments,
  CommerceValidationExtension,
  ConfirmedCheckout,
  GuestOrderRecoveryOptions,
  OrderStatus,
  PaymentStatus,
  ProductType,
  ResolveCartOwner,
  StripeCheckoutOptions,
  SubscriptionStatus,
  TanCommerceOptions,
} from "./types.ts";

export type { MailAdapter, MailAdapterFactory, MailMessage } from "./mail.ts";
export { getMailAdapter, noopMailAdapter, sendMail, setMailAdapter } from "./mail.ts";

export type {
  ChargeInput,
  ChargeResult,
  HostedCheckoutInput,
  HostedCheckoutResult,
  PaymentProvider,
  PaymentProviderCapabilities,
  PaymentProviderId,
  RefundInput,
  RefundResult,
  WebhookEvent,
  WebhookVerifyInput,
} from "./payment-provider/types.ts";
