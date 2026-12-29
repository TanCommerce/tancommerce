import { CmsError } from "@tanstack/cms-core";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import type { CartItem, CommerceItemConfiguration, CommerceItemPricingExtension } from "./types.ts";

export const itemConfigurationSchema = z
  .record(z.string().min(1).max(100), z.json())
  .refine((value) => Object.keys(value).length <= 20);
export const itemPricingVersionsSchema = z
  .array(z.tuple([z.string().min(1).max(100), z.string().min(1).max(512)]))
  .max(20);

/** Compute a line total without accepting a client-provided amount. */
export function itemLineSubtotal(item: Readonly<CartItem>) {
  const total = BigInt(item.unitAmount) * BigInt(item.quantity) + BigInt(item.lineAdjustment ?? 0);
  if (total < 0n || total > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new CmsError("The product line price is invalid.", "CONFLICT");
  }
  return Number(total);
}

export async function priceConfiguredItem(
  item: CartItem,
  input: unknown,
  extensions: ReadonlyArray<CommerceItemPricingExtension> | undefined,
  transaction?: StorageOps,
  cartOwner?: string,
): Promise<CartItem> {
  const parsed = itemConfigurationSchema.safeParse(input ?? {});
  if (!parsed.success || (extensions?.length ?? 0) > 20) {
    throw new CmsError("Product configuration is invalid.", "CONFLICT");
  }
  const remaining = new Map(Object.entries(parsed.data));
  const seen = new Set<string>();
  const configuration: CommerceItemConfiguration = {};
  const versions: Array<[string, string]> = [];
  let adjustment = 0n;
  let shopperHidden = false;
  for (const extension of extensions ?? []) {
    if (!extension.id || extension.id.length > 100 || seen.has(extension.id)) {
      throw new CmsError("Product pricing configuration is invalid.", "INTERNAL");
    }
    seen.add(extension.id);
    const result = await extension.resolve({
      item: {
        variantId: item.variantId,
        productId: item.productId,
        quantity: item.quantity,
        unitAmount: item.unitAmount,
        currency: item.currency,
        ...(item.attributeTermIds ? { attributeTermIds: item.attributeTermIds } : null),
      },
      configuration: remaining.get(extension.id),
      transaction,
      cartOwner,
    });
    remaining.delete(extension.id);
    const version = z.string().min(1).max(512).safeParse(result.version);
    const amount = z.int().safe().safeParse(result.adjustment);
    if (!version.success || !amount.success) {
      throw new CmsError("Product pricing is unavailable.", "CONFLICT");
    }
    if (result.configuration !== undefined) {
      const value = z.json().safeParse(result.configuration);
      if (!value.success) {
        throw new CmsError("Product configuration is invalid.", "CONFLICT");
      }
      configuration[extension.id] = value.data;
    }
    shopperHidden ||= result.shopperHidden === true;
    adjustment += BigInt(amount.data);
    versions.push([extension.id, version.data]);
  }
  if (
    remaining.size ||
    adjustment < BigInt(Number.MIN_SAFE_INTEGER) ||
    adjustment > BigInt(Number.MAX_SAFE_INTEGER)
  ) {
    throw new CmsError("Product pricing is unavailable.", "CONFLICT");
  }
  const {
    configuration: _configuration,
    lineAdjustment: _adjustment,
    pricingVersions: _versions,
    shopperHidden: _hidden,
    ...base
  } = item;
  const priced = {
    ...base,
    ...(shopperHidden ? { shopperHidden: true as const } : null),
    ...(Object.keys(configuration).length ? { configuration } : null),
    ...(adjustment !== 0n ? { lineAdjustment: Number(adjustment) } : null),
    ...(versions.length ? { pricingVersions: versions } : null),
  };
  if (shopperHidden && itemLineSubtotal(priced) !== 0) {
    throw new CmsError("Hidden product components must have zero price.", "CONFLICT");
  }
  itemLineSubtotal(priced);
  return priced;
}
