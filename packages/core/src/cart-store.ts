import { createHash } from "node:crypto";
import { validateCommerce } from "./validation.ts";
import type { CommerceValidationExtension } from "./types.ts";
import { CmsError } from "@tanstack/cms-core";
import { commitDocument, getAs, isCmsError, systemContext } from "@tanstack/cms-core/server";
import { z } from "zod";
import { parseCatalogVariant } from "./catalog-variant.ts";
import { isCanonicalTaxClass } from "./tax-class.ts";
import {
  cartCollection,
  catalogCurrencies,
  productCollection,
  productVariantCollection,
} from "./collections/index.ts";
import type { Cart, CartItem, ProductTaxStatus } from "./types.ts";

const context = systemContext("access the cart of a verified TanCommerce shopper");
const cartItemsSchema = z.array(
  z.object({
    variantId: z.string(),
    productId: z.string(),
    quantity: z.int().positive(),
    unitAmount: z.int().nonnegative(),
    currency: z.enum(catalogCurrencies),
  }),
);
const productTaxProfileSchema = z.object({
  taxStatus: z.enum(["taxable", "shipping", "none"]).default("taxable"),
  taxClass: z.string().default("").refine(isCanonicalTaxClass),
});

export function cartId(name: string, owner: string) {
  return `cart-${createHash("sha256")
    .update(JSON.stringify([name, owner]))
    .digest("hex")}`;
}

async function readCart(id: string): Promise<{
  items: Array<CartItem>;
  couponCode?: string;
  revision: number;
}> {
  const record = await getAs(context, {
    collection: cartCollection.name,
    id,
    staged: false,
    populate: false,
  });
  if (!record) {
    return { items: [], revision: 0 };
  }
  const items = cartItemsSchema.safeParse(record.doc.items);
  const couponCode = z
    .preprocess((value) => (value === "" ? undefined : value), z.string().min(1).max(64).optional())
    .safeParse(record.doc.couponCode);
  if (!items.success || !couponCode.success || typeof record.doc._revision !== "number") {
    throw new CmsError("The cart could not be read.", "INTERNAL");
  }
  return {
    items: items.data,
    ...(couponCode.data ? { couponCode: couponCode.data } : null),
    revision: record.doc._revision,
  };
}

function cartView(items: Array<CartItem>, couponCode?: string): Cart {
  return {
    items,
    currency: items[0]?.currency ?? null,
    ...(couponCode ? { couponCode } : null),
  };
}

export async function loadCatalogSelection(
  variantId: string,
  quantity: number,
): Promise<{
  item: CartItem;
  taxProfile: { taxStatus: ProductTaxStatus; taxClass: string };
  inventory: number | null;
  productCategoryIds: Array<string>;
}> {
  const productContext = systemContext(
    "Resolve a published product and private eligibility fields",
    {
      mode: "live",
    },
  );
  const record = await getAs(
    systemContext("Resolve a published variant for a shopper cart", { mode: "live" }),
    {
      collection: productVariantCollection.name,
      id: variantId,
      populate: false,
    },
  );
  const variant = record && parseCatalogVariant(record);
  const product = variant
    ? await getAs(productContext, {
        collection: productCollection.name,
        id: variant.product,
        populate: false,
      })
    : null;
  if (
    !variant ||
    !product ||
    product.doc.published !== true ||
    product.doc.productType === "external" ||
    product.doc.productType === "grouped"
  ) {
    throw new CmsError("Product variant not found.", "NOT_FOUND");
  }
  if (!variant.inStock || (variant.trackInventory && quantity > variant.inventory)) {
    throw new CmsError("There is insufficient stock for that quantity.", "CONFLICT");
  }
  const productCategoryIds = z.array(z.string().min(1)).safeParse(product.doc.categories ?? []);
  if (!productCategoryIds.success) {
    throw new CmsError("Product eligibility could not be read.", "INTERNAL");
  }
  const taxProfile = productTaxProfileSchema.safeParse({
    taxStatus: product.doc.taxStatus,
    taxClass: product.doc.taxClass,
  });
  if (!taxProfile.success) {
    throw new CmsError("Product tax configuration could not be read.", "INTERNAL");
  }
  return {
    item: {
      variantId,
      productId: variant.product,
      quantity,
      unitAmount: variant.amount,
      currency: variant.currency,
    },
    taxProfile: taxProfile.data,
    inventory: variant.trackInventory ? variant.inventory : null,
    productCategoryIds: [...productCategoryIds.data].sort(),
  };
}

export function readOwnedCart(name: string, owner: string) {
  return readCart(cartId(name, owner));
}

export async function getCart(name: string, owner: string) {
  const { items, couponCode } = await readOwnedCart(name, owner);
  return cartView(items, couponCode);
}

export async function updateCartCoupon(
  name: string,
  owner: string,
  couponCode: string | null,
  validate?: (items: ReadonlyArray<CartItem>) => Promise<void>,
) {
  const id = cartId(name, owner);
  for (let attempt = 0; attempt < 3; attempt++) {
    const current = await readCart(id);
    if (couponCode) {
      if (current.items.length === 0) {
        throw new CmsError("Add an item before applying a coupon.", "CONFLICT");
      }
      await validate?.(current.items);
    }
    try {
      await commitDocument(
        cartCollection.name,
        id,
        {
          items: current.items,
          ...(couponCode ? { couponCode } : null),
          published: false,
        },
        {
          actor: "tancommerce-cart",
          expectedRevision: current.revision,
          expectedPendingVersion: 0,
          ctx: context,
        },
      );
      return cartView(current.items, couponCode ?? undefined);
    } catch (error) {
      if (!isCmsError(error) || error.code !== "CONFLICT") {
        throw error;
      }
    }
  }
  throw new CmsError("The cart changed. Retry the operation.", "CONFLICT");
}

export async function setCartItem(
  name: string,
  owner: string,
  variantId: string,
  quantity: number,
  request: Request,
  extensions?: Array<CommerceValidationExtension>,
) {
  const id = cartId(name, owner);
  const item = quantity === 0 ? null : (await loadCatalogSelection(variantId, quantity)).item;

  for (let attempt = 0; attempt < 3; attempt++) {
    const current = await readCart(id);
    const existingIndex = current.items.findIndex((line) => line.variantId === variantId);
    const items = current.items.filter((line) => line.variantId !== variantId);
    if (!item && items.length === current.items.length) {
      return cartView(items, current.couponCode);
    }
    if (item) {
      if (items.length > 0 && items[0]?.currency !== item.currency) {
        throw new CmsError("A cart can only contain one currency.", "CONFLICT");
      }
      if (existingIndex < 0) {
        items.push(item);
      } else {
        items.splice(existingIndex, 0, item);
      }
    }

    if (quantity !== 0) {
      await validateCommerce(extensions, "cart", items, request);
    }
    try {
      await commitDocument(
        cartCollection.name,
        id,
        {
          items,
          ...(current.couponCode ? { couponCode: current.couponCode } : null),
          published: false,
        },
        {
          actor: "tancommerce-cart",
          expectedRevision: current.revision,
          expectedPendingVersion: 0,
          ctx: context,
        },
      );
      return cartView(items, current.couponCode);
    } catch (error) {
      if (!isCmsError(error) || error.code !== "CONFLICT") {
        throw error;
      }
    }
  }
  throw new CmsError("The cart changed. Retry the operation.", "CONFLICT");
}
