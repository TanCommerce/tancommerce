/** Shared commerce entity types (scaffold surface; expand per phase). */

export type ProductType = "simple" | "variable" | "subscription" | "digital" | "bundle";

export type OrderStatus =
  | "pending"
  | "paid"
  | "fulfilled"
  | "cancelled"
  | "refunded"
  | "partially_refunded";

export type PaymentStatus =
  | "unpaid"
  | "authorized"
  | "paid"
  | "failed"
  | "refunded"
  | "partially_refunded";

export type SubscriptionStatus =
  | "trialing"
  | "active"
  | "past_due"
  | "paused"
  | "cancelled"
  | "expired";

export type CartItem = {
  variantId: string;
  productId: string;
  quantity: number;
  /** Snapshot unit price in minor units at add-to-cart; re-priced at checkout. */
  unitAmount: number;
  currency: string;
};

import type { tancommerceDefinition } from "./plugin/definition.ts";

export type TanCommerceOptions = {
  /**
   * Plugin / definition name. Default `tancommerce`.
   * Useful if a host ever mounts multiple independent stores.
   */
  id?: string;
  /** Supply the same custom definition object used by the CMS host. */
  definition?: typeof tancommerceDefinition;
};
