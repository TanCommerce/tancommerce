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
 * Shopper auth: host BYO via `auth.getUser` — core stays auth-agnostic.
 */

import { definePlugin } from "@tanstack/cms-core";
import type { TanCommerceOptions } from "./types.ts";
import {
  createTancommerceDefinition,
  tancommerceDefinition,
  TANCOMMERCE_PLUGIN_NAME,
} from "./plugin/definition.ts";
import { createTancommerceRuntime } from "./plugin/runtime.ts";

export function tancommerce(options: TanCommerceOptions = {}) {
  return definePlugin({
    definition:
      options.definition ??
      (options.id ? createTancommerceDefinition({ id: options.id }) : tancommerceDefinition),
    runtime: createTancommerceRuntime(),
  });
}

export { createTancommerceDefinition, tancommerceDefinition, TANCOMMERCE_PLUGIN_NAME };

export { createTancommerceRuntime };
export { tancommerceCollections } from "./collections/index.ts";
export {
  privateCommerceAccess,
  publicCatalogAccess,
  staffOnlyAccess,
  STAFF_ROLES,
} from "./access.ts";

export type { Money } from "./money.ts";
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
  CartItem,
  OrderStatus,
  PaymentStatus,
  ProductType,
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
