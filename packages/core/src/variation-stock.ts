import type { ReadResult } from "@tanstack/cms-core";
import type { parseCatalogVariant } from "./catalog-variant.ts";

type Variant = NonNullable<ReturnType<typeof parseCatalogVariant>>;

/** Resolve the stock owner from persisted catalog records only. */
export function resolveVariationStock(
  variant: Variant,
  variantDocument: ReadResult["doc"],
  product: Pick<ReadResult, "id" | "doc">,
  outOfStockThreshold = 0,
): (Variant & { stockProductId?: string }) | null {
  const source = variantDocument.stockSource;
  if (source === undefined || source === "variant") {
    return { ...variant, stockProductId: undefined };
  }
  const quantity = product.doc.sharedStockQuantity;
  const policy = product.doc.backorders ?? "no";
  if (
    source !== "product" ||
    product.doc.productType !== "variable" ||
    product.doc.sharedStockEnabled !== true ||
    typeof quantity !== "number" ||
    !Number.isSafeInteger(quantity) ||
    quantity < 0 ||
    (policy !== "no" && policy !== "notify" && policy !== "allow")
  ) {
    return null;
  }
  return {
    ...variant,
    stockProductId: product.id,
    inventory: quantity,
    trackInventory: true,
    backorders: policy,
    inStock: quantity > outOfStockThreshold || policy !== "no",
    ...(policy === "notify" && quantity === 0
      ? { onBackorder: true as const }
      : { onBackorder: undefined }),
  };
}
