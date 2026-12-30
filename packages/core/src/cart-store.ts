import { resolveProductDimensions } from "./shipping-dimensions.ts";
import type { ProductDimensions } from "./shipping-dimensions.ts";
import { createHash } from "node:crypto";
import { validateCommerce } from "./validation.ts";
import type { CommerceValidationExtension } from "./types.ts";
import { CmsError } from "@tanstack/cms-core";
import { commitDocument, getAs, isCmsError, systemContext } from "@tanstack/cms-core/server";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import type { JsonValue } from "@tanstack/cms-core/definition";
import { parseCatalogVariant } from "./catalog-variant.ts";
import { resolveVariationStock } from "./variation-stock.ts";
import { checkoutDestinationSchema } from "./checkout-destination.ts";
import { loadShippingMethodsForDestination } from "./shipping-methods.ts";
import { loadStoreTimeZone } from "./store-time-zone.ts";
import { isCanonicalTaxClass } from "./tax-class.ts";
import {
  cartCollection,
  catalogCurrencies,
  productCollection,
  productVariantCollection,
} from "./collections/index.ts";
import { loadStoreStockAlertSettings } from "./stock-alert-settings.ts";
import type { Cart, CartItem, CheckoutDestination, ProductTaxStatus } from "./types.ts";
import {
  parseDigitalDownloadSettings,
  resolveDigitalDownloadQuantity,
} from "./download-settings.ts";
import { validCartVariationSelection } from "./variation-cart-selection.ts";
import { variationTermIdsSchema } from "./variation-selection-schema.ts";
import { resolveCatalogVariation } from "./catalog.ts";
import {
  itemConfigurationSchema,
  itemPricingVersionsSchema,
  priceConfiguredItem,
} from "./item-pricing.ts";
import type {
  CommerceCartBundleExtension,
  CommerceItemConfiguration,
  CommerceItemPricingExtension,
} from "./types.ts";

const context = systemContext("access the cart of a verified TanCommerce shopper");
const cartItemsSchema = z.array(
  z.object({
    variantId: z.string(),
    productId: z.string(),
    quantity: z.int().positive(),
    unitAmount: z.int().nonnegative(),
    currency: z.enum(catalogCurrencies),
    attributeTermIds: variationTermIdsSchema.optional(),
    configuration: itemConfigurationSchema.optional(),
    lineAdjustment: z.int().safe().optional(),
    pricingVersions: itemPricingVersionsSchema.optional(),
    shopperHidden: z.literal(true).optional(),
  }),
);
const productTaxProfileSchema = z.object({
  taxStatus: z.enum(["taxable", "shipping", "none"]).default("taxable"),
  taxClass: z.string().default("").refine(isCanonicalTaxClass),
});
const optionalShippingClassIdSchema = z.preprocess(
  (value) => (value === "" || value === null ? undefined : value),
  z.string().trim().min(1).max(200).optional(),
);

function catalogWeight(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "") {
    return undefined;
  }
  const numericWeight =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^-?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value)
        ? Number(value)
        : Number.NaN;
  if (!Number.isFinite(numericWeight)) {
    throw new CmsError("Product shipping weight could not be read.", "INTERNAL", {
      reason: "PRODUCT_WEIGHT_INVALID",
    });
  }
  // WooCommerce clamps negative legacy weights to zero. Collection validation rejects new ones.
  return Math.max(0, numericWeight);
}

export function cartId(name: string, owner: string) {
  return `cart-${createHash("sha256")
    .update(JSON.stringify([name, owner]))
    .digest("hex")}`;
}

function isEmptyJsonObject(value: unknown): value is Record<string, never> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).length === 0
  );
}

async function readCart(id: string): Promise<{
  items: Array<CartItem>;
  couponCodes: Array<string>;
  billingDestination?: CheckoutDestination;
  checkoutDestination?: CheckoutDestination;
  shippingMethodId?: string;
  selectedCurrency?: (typeof catalogCurrencies)[number];
  revision: number;
}> {
  const record = await getAs(context, {
    collection: cartCollection.name,
    id,
    staged: false,
    populate: false,
  });
  if (!record) {
    return { items: [], couponCodes: [], revision: 0 };
  }
  const items = cartItemsSchema.safeParse(record.doc.items);
  const selectedCurrency = catalogCurrencies.find(
    (currency) => currency === record.doc.selectedCurrency,
  );
  const legacyCouponCode = z
    .preprocess((value) => (value === "" ? undefined : value), z.string().min(1).max(64).optional())
    .safeParse(record.doc.couponCode);
  const couponCodes = z
    .preprocess(
      (value) => (isEmptyJsonObject(value) ? undefined : value),
      z.array(z.string().min(1).max(64)).optional(),
    )
    .safeParse(record.doc.couponCodes);
  const shippingMethodId = z
    .preprocess(
      (value) => (value === "" ? undefined : value),
      z.string().trim().min(1).max(200).optional(),
    )
    .safeParse(record.doc.shippingMethodId);
  if (
    !items.success ||
    !legacyCouponCode.success ||
    !couponCodes.success ||
    !shippingMethodId.success ||
    typeof record.doc._revision !== "number"
  ) {
    throw new CmsError("The cart could not be read.", "INTERNAL");
  }
  const appliedCoupons = couponCodes.data ?? (legacyCouponCode.data ? [legacyCouponCode.data] : []);
  if (legacyCouponCode.data && appliedCoupons[0] !== legacyCouponCode.data) {
    throw new CmsError("The cart could not be read.", "INTERNAL");
  }
  let checkoutDestination: CheckoutDestination | undefined;
  // CMS storage represents an unset optional JSON field as an empty object.
  if (
    record.doc.checkoutDestination !== undefined &&
    record.doc.checkoutDestination !== null &&
    !isEmptyJsonObject(record.doc.checkoutDestination)
  ) {
    const parsedDestination = checkoutDestinationSchema.safeParse(record.doc.checkoutDestination);
    if (!parsedDestination.success) {
      throw new CmsError("The checkout destination could not be read.", "INTERNAL");
    }
    checkoutDestination = parsedDestination.data;
  }
  let billingDestination: CheckoutDestination | undefined;
  if (
    record.doc.billingDestination !== undefined &&
    record.doc.billingDestination !== null &&
    !isEmptyJsonObject(record.doc.billingDestination)
  ) {
    const parsedDestination = checkoutDestinationSchema.safeParse(record.doc.billingDestination);
    if (!parsedDestination.success) {
      throw new CmsError("The billing destination could not be read.", "INTERNAL");
    }
    billingDestination = parsedDestination.data;
  }
  return {
    items: items.data,
    couponCodes: appliedCoupons,
    ...(billingDestination ? { billingDestination } : null),
    ...(checkoutDestination ? { checkoutDestination } : null),
    ...(shippingMethodId.data ? { shippingMethodId: shippingMethodId.data } : null),
    selectedCurrency,
    revision: record.doc._revision,
  };
}

async function cartView(
  name: string,
  owner: string,
  items: Array<CartItem>,
  couponCodes: ReadonlyArray<string> = [],
  checkoutDestination?: CheckoutDestination,
  shippingMethodId?: string,
  billingDestination?: CheckoutDestination,
  selectedCurrency?: string,
): Promise<Cart> {
  const quantities = new Map<string, number>();
  for (const item of items) {
    quantities.set(item.variantId, (quantities.get(item.variantId) ?? 0) + item.quantity);
  }
  const resolvedItems = await Promise.all(
    items.map(async (item) => {
      const record = await getAs(context, {
        collection: productVariantCollection.name,
        id: item.variantId,
        staged: false,
        populate: false,
      });
      const variant = record && parseCatalogVariant(record);
      const product = variant
        ? await getAs(context, {
            collection: productCollection.name,
            id: variant.product,
            staged: false,
            populate: false,
          })
        : null;
      const baseVariant =
        record && product
          ? parseCatalogVariant(record, { productBackorders: product.doc.backorders })
          : null;
      const resolvedVariant =
        baseVariant && record && product
          ? resolveVariationStock(baseVariant, record.doc, product)
          : null;
      return {
        item,
        variant:
          record?.doc.published === true && product?.doc.published === true
            ? resolvedVariant
            : null,
      };
    }),
  );
  const stockProductIds = new Map(
    resolvedItems.flatMap(({ item, variant }) =>
      variant?.stockProductId ? [[item.variantId, variant.stockProductId] as const] : [],
    ),
  );
  const { loadCompetingStockReservations } = await import("./checkout-store.ts");
  const competingReservations = await loadCompetingStockReservations({
    cartKey: cartId(name, owner),
    variantIds: [...quantities.keys()],
    stockProductIds,
  });
  const requested = new Map<string, number>();
  const shopperItems = resolvedItems.map(({ item, variant }) => {
    const key = variant?.stockProductId
      ? "product:" + variant.stockProductId
      : "variant:" + item.variantId;
    const quantity = (requested.get(key) ?? 0) + item.quantity;
    requested.set(key, quantity);
    return variant?.trackInventory &&
      variant.backorders === "notify" &&
      quantity > Math.max(0, variant.inventory - (competingReservations.get(item.variantId) ?? 0))
      ? { ...item, backorderNotice: true as const }
      : item;
  });
  return {
    items: shopperItems.filter((item) => !item.shopperHidden),
    currency: selectedCurrency ?? shopperItems[0]?.currency ?? null,
    ...(couponCodes.length > 0
      ? { couponCode: couponCodes[0], couponCodes: [...couponCodes] }
      : null),
    ...(billingDestination ? { billingDestination } : null),
    ...(checkoutDestination ? { checkoutDestination } : null),
    ...(shippingMethodId ? { shippingMethodId } : null),
  };
}

export async function loadCatalogSelection(
  variantId: string,
  quantity: number,
  options: {
    outOfStockThreshold?: number;
    transaction?: StorageOps;
    attributeTermIds?: Array<string>;
    requestedCurrency?: string;
    allowBundleParent?: boolean;
  } = {},
): Promise<{
  item: CartItem;
  /** Server-derived sale eligibility, kept out of persisted and public cart shapes. */
  onSale: boolean;
  taxProfile: { taxStatus: ProductTaxStatus; taxClass: string };
  inventory: number | null;
  stockProductId?: string;
  /** Server-derived managed stock policy, never accepted from a cart request. */
  backorders: "no" | "notify" | "allow";
  /** Server-only product policy. Never included in the public cart item shape. */
  soldIndividually: boolean;
  productCategoryIds: Array<string>;
  productBrandIds: Array<string>;
  requiresShipping: boolean;
  shippingClassId?: string;
  /** Per-item weight in the private store weight unit. Shipped items without a weight use zero. */
  weight?: number;
  dimensions?: ProductDimensions;
  /** Physical container details for an opt-in bundle shipping projection. */
  bundleContainer?: {
    requiresShipping: boolean;
    weight: number;
    shippingClassId?: string;
    dimensions?: ProductDimensions;
  };
  /** Server-only host asset references, copied into the private order snapshot at confirmation. */
  downloadSettings: ReturnType<typeof parseDigitalDownloadSettings>;
}> {
  const productContext = systemContext(
    "Resolve a published product and private eligibility fields",
    {
      mode: "live",
    },
  );
  const record = options.transaction
    ? await options.transaction.getDocument(productVariantCollection.name, variantId)
    : await getAs(
        systemContext("Resolve a published variant for a shopper cart", { mode: "live" }),
        {
          collection: productVariantCollection.name,
          id: variantId,
          populate: false,
        },
      );
  const [timeZone, stockSettings] = await Promise.all([
    record?.doc.salePriceEnabled === true ? loadStoreTimeZone() : "UTC",
    options.outOfStockThreshold === undefined && record
      ? loadStoreStockAlertSettings()
      : Promise.resolve(undefined),
  ]);
  const outOfStockThreshold =
    options.outOfStockThreshold ?? stockSettings?.outOfStockThreshold ?? 0;
  const variant = record && parseCatalogVariant(record, { timeZone, outOfStockThreshold });
  const product = variant
    ? options.transaction
      ? await options.transaction.getDocument(productCollection.name, variant.product)
      : await getAs(productContext, {
          collection: productCollection.name,
          id: variant.product,
          populate: false,
        })
    : null;
  const baseVariant =
    record && product
      ? parseCatalogVariant(record, {
          timeZone,
          outOfStockThreshold,
          productBackorders: product.doc.backorders,
        })
      : null;
  const resolvedVariant =
    baseVariant && record && product
      ? resolveVariationStock(baseVariant, record.doc, product, outOfStockThreshold)
      : null;
  const variantShippingClass = optionalShippingClassIdSchema.safeParse(record?.doc.shippingClass);
  const productShippingClass = optionalShippingClassIdSchema.safeParse(product?.doc.shippingClass);
  const variantVirtual = z.boolean().optional().safeParse(record?.doc.virtual);
  const productVirtual = z.boolean().optional().safeParse(product?.doc.virtual);
  if (
    !resolvedVariant ||
    !product ||
    !variantShippingClass.success ||
    !productShippingClass.success ||
    !variantVirtual.success ||
    !productVirtual.success ||
    product.doc.published !== true ||
    product.doc.productType === "external" ||
    product.doc.productType === "grouped" ||
    (product.doc.productType === "bundle" && !options.allowBundleParent) ||
    record?.doc.published !== true
  ) {
    throw new CmsError("Product variant not found.", "NOT_FOUND");
  }
  const pricedVariant =
    record && options.requestedCurrency
      ? parseCatalogVariant(record, {
          timeZone,
          outOfStockThreshold,
          productBackorders: product.doc.backorders,
          requestedCurrency: options.requestedCurrency,
        })
      : resolvedVariant;
  if (!pricedVariant) {
    throw new CmsError("This item is unavailable in the selected currency.", "CONFLICT", {
      reason: "CART_CURRENCY_PRICE_UNAVAILABLE",
    });
  }
  const anyAttributes = record?.doc.variationAnyAttributes;
  const needsSelection =
    anyAttributes !== undefined &&
    anyAttributes !== null &&
    (!Array.isArray(anyAttributes) || anyAttributes.length > 0);
  const attributeTermIds =
    needsSelection && record && product
      ? await validCartVariationSelection(
          product,
          record,
          options.attributeTermIds,
          options.transaction,
        )
      : null;
  if (needsSelection && !attributeTermIds) {
    throw new CmsError("This variation requires valid saved attribute selections.", "CONFLICT", {
      reason: "VARIATION_SELECTION_REQUIRED",
    });
  }
  if (
    !resolvedVariant.inStock ||
    (resolvedVariant.trackInventory &&
      quantity > resolvedVariant.inventory &&
      resolvedVariant.backorders === "no")
  ) {
    throw new CmsError("There is insufficient stock for that quantity.", "CONFLICT");
  }
  const productCategoryIds = z.array(z.string().min(1)).safeParse(product.doc.categories ?? []);
  const productBrandIds = z.array(z.string().min(1)).safeParse(product.doc.brands ?? []);
  if (!productCategoryIds.success || !productBrandIds.success) {
    throw new CmsError("Product eligibility could not be read.", "INTERNAL");
  }
  const taxProfile = productTaxProfileSchema.safeParse({
    taxStatus: product.doc.taxStatus,
    taxClass: product.doc.taxClass,
  });
  if (!taxProfile.success) {
    throw new CmsError("Product tax configuration could not be read.", "INTERNAL");
  }
  const productDownloads = parseDigitalDownloadSettings(product.doc);
  const variantDownloads = parseDigitalDownloadSettings(record.doc);
  if (!productDownloads || !variantDownloads) {
    throw new CmsError("Product download configuration could not be read.", "INTERNAL");
  }
  const useVariantDownloads =
    product.doc.productType === "variable" || variantDownloads.files.length > 0;
  const downloadSettings =
    product.doc.productType === "bundle"
      ? { files: [], downloadLimit: 0, expiryDays: 0 }
      : resolveDigitalDownloadQuantity(
          useVariantDownloads ? variantDownloads : productDownloads,
          useVariantDownloads ? record.doc : product.doc,
          quantity,
        );
  if (!downloadSettings) {
    throw new CmsError("Product download limits are unavailable.", "CONFLICT");
  }
  // Keep legacy digital products virtual. Simple products use their product flag, while variable
  // products use the WooCommerce per-variation virtual flag.
  const requiresShipping =
    product.doc.productType === "digital" || product.doc.productType === "bundle"
      ? false
      : product.doc.productType === "variable"
        ? variantVirtual.data !== true
        : productVirtual.data !== true && variantVirtual.data !== true;
  const containerPhysical =
    product.doc.productType === "bundle" &&
    options.allowBundleParent &&
    productVirtual.data !== true &&
    variantVirtual.data !== true;
  const dimensions =
    requiresShipping || containerPhysical ? resolveProductDimensions(product.doc, record.doc) : {};
  const weight = catalogWeight(record.doc.weight) ?? catalogWeight(product.doc.weight) ?? 0;
  return {
    item: {
      variantId,
      productId: resolvedVariant.product,
      quantity,
      unitAmount: pricedVariant.amount,
      currency: pricedVariant.currency,
      ...(attributeTermIds ? { attributeTermIds } : null),
    },
    onSale: pricedVariant.onSale,
    taxProfile: taxProfile.data,
    inventory: resolvedVariant.trackInventory ? resolvedVariant.inventory : null,
    ...(resolvedVariant.stockProductId ? { stockProductId: resolvedVariant.stockProductId } : null),
    backorders: resolvedVariant.trackInventory ? resolvedVariant.backorders : "no",
    soldIndividually: product.doc.soldIndividually === true,
    productCategoryIds: [...productCategoryIds.data].sort(),
    productBrandIds: [...productBrandIds.data].sort(),
    requiresShipping,
    ...(product.doc.productType === "bundle" && options.allowBundleParent
      ? {
          bundleContainer: {
            requiresShipping: productVirtual.data !== true && variantVirtual.data !== true,
            weight,
            ...((variantShippingClass.data ?? productShippingClass.data)
              ? { shippingClassId: variantShippingClass.data ?? productShippingClass.data }
              : null),
            ...(Object.keys(dimensions).length ? { dimensions } : null),
          },
        }
      : null),
    downloadSettings,
    ...(requiresShipping
      ? { weight, ...(Object.keys(dimensions).length ? { dimensions } : null) }
      : null),
    ...(requiresShipping && (variantShippingClass.data ?? productShippingClass.data)
      ? { shippingClassId: variantShippingClass.data ?? productShippingClass.data }
      : null),
  };
}

export function readOwnedCart(name: string, owner: string) {
  return readCart(cartId(name, owner));
}

export async function getCart(name: string, owner: string) {
  const {
    items,
    couponCodes,
    checkoutDestination,
    shippingMethodId,
    billingDestination,
    selectedCurrency,
  } = await readOwnedCart(name, owner);
  return cartView(
    name,
    owner,
    items,
    couponCodes,
    checkoutDestination,
    shippingMethodId,
    billingDestination,
    selectedCurrency,
  );
}

export async function updateCartCoupons(
  name: string,
  owner: string,
  couponCodes: ReadonlyArray<string>,
  validate?: (
    items: ReadonlyArray<CartItem>,
    currentCouponCodes: ReadonlyArray<string>,
    cart: Pick<Cart, "checkoutDestination" | "billingDestination" | "shippingMethodId">,
  ) => Promise<ReadonlyArray<string>> | ReadonlyArray<string>,
) {
  const id = cartId(name, owner);
  for (let attempt = 0; attempt < 3; attempt++) {
    const current = await readCart(id);
    let nextCouponCodes = [...couponCodes];
    if (validate) {
      if (couponCodes.length > 0 && current.items.length === 0) {
        throw new CmsError("Add an item before applying a coupon.", "CONFLICT");
      }
      nextCouponCodes = [...(await validate(current.items, current.couponCodes, current))];
    } else if (couponCodes.length > 0 && current.items.length === 0) {
      throw new CmsError("Add an item before applying a coupon.", "CONFLICT");
    }
    try {
      await commitDocument(
        cartCollection.name,
        id,
        {
          items: current.items,
          ...(nextCouponCodes.length > 0
            ? { couponCode: nextCouponCodes[0], couponCodes: nextCouponCodes }
            : null),
          ...(current.billingDestination
            ? { billingDestination: current.billingDestination }
            : null),
          ...(current.checkoutDestination
            ? { checkoutDestination: current.checkoutDestination }
            : null),
          ...(current.shippingMethodId ? { shippingMethodId: current.shippingMethodId } : null),
          ...(current.selectedCurrency ? { selectedCurrency: current.selectedCurrency } : null),
          published: false,
        },
        {
          actor: "tancommerce-cart",
          expectedRevision: current.revision,
          expectedPendingVersion: 0,
          ctx: context,
        },
      );
      return await cartView(
        name,
        owner,
        current.items,
        nextCouponCodes,
        current.checkoutDestination,
        current.shippingMethodId,
        current.billingDestination,
        current.selectedCurrency,
      );
    } catch (error) {
      if (!isCmsError(error) || error.code !== "CONFLICT") {
        throw error;
      }
    }
  }
  throw new CmsError("The cart changed. Retry the operation.", "CONFLICT");
}

/** Add selected simple children of a published group in one revision-checked cart write. */
/** Resolve a bundle parent only when a registered pricing extension owns its configuration. */
export function loadConfiguredCatalogSelection(
  variantId: string,
  quantity: number,
  options: Parameters<typeof loadCatalogSelection>[2],
  configuration: unknown,
  extensions?: ReadonlyArray<CommerceItemPricingExtension>,
) {
  const parsed = itemConfigurationSchema.safeParse(configuration ?? {});
  const allowBundleParent =
    parsed.success &&
    (extensions ?? []).some(
      (extension) => extension.allowBundleParent && parsed.data[extension.id] !== undefined,
    );
  return loadCatalogSelection(variantId, quantity, { ...options, allowBundleParent });
}

/** Persist a complete cart revision while retaining checkout preferences. */
async function commitCartItems(
  id: string,
  current: Awaited<ReturnType<typeof readCart>>,
  items: Array<CartItem>,
) {
  await commitDocument(
    cartCollection.name,
    id,
    {
      items,
      ...(current.couponCodes.length
        ? { couponCode: current.couponCodes[0], couponCodes: current.couponCodes }
        : null),
      ...(current.billingDestination ? { billingDestination: current.billingDestination } : null),
      ...(current.checkoutDestination
        ? { checkoutDestination: current.checkoutDestination }
        : null),
      ...(current.shippingMethodId ? { shippingMethodId: current.shippingMethodId } : null),
      ...(current.selectedCurrency ? { selectedCurrency: current.selectedCurrency } : null),
      published: false,
    },
    {
      actor: "tancommerce-cart",
      expectedRevision: current.revision,
      expectedPendingVersion: 0,
      ctx: context,
    },
  );
}

async function viewUpdatedCart(
  name: string,
  owner: string,
  current: Awaited<ReturnType<typeof readCart>>,
  items: Array<CartItem>,
) {
  return cartView(
    name,
    owner,
    items,
    current.couponCodes,
    current.checkoutDestination,
    current.shippingMethodId,
    current.billingDestination,
    current.selectedCurrency,
  );
}

/** Resolve and add all bundle components in one revision. Existing variant collisions fail closed. */
export async function addCartBundle(
  name: string,
  owner: string,
  input: { productId: string; quantity: number; selection: JsonValue },
  request: Request,
  bundle: CommerceCartBundleExtension,
  extensions?: Array<CommerceValidationExtension>,
  pricingExtensions?: Array<CommerceItemPricingExtension>,
) {
  return changeCartBundle(name, owner, input, request, bundle, extensions, pricingExtensions);
}

async function changeCartBundle(
  name: string,
  owner: string,
  input: { productId: string; quantity: number; selection: JsonValue } | undefined,
  request: Request,
  bundle: CommerceCartBundleExtension,
  extensions?: Array<CommerceValidationExtension>,
  pricingExtensions?: Array<CommerceItemPricingExtension>,
  resize?: { variantId: string; quantity: number; selection?: JsonValue },
) {
  const id = cartId(name, owner);
  for (let attempt = 0; attempt < 3; attempt++) {
    const current = await readCart(id);
    let items = [...current.items];
    let resolvedInput = input;
    if (resize) {
      const configuration = items.find((item) => item.variantId === resize.variantId)
        ?.configuration?.[bundle.id];
      if (configuration === undefined) {
        throw new CmsError("Bundle cart item not found.", "NOT_FOUND");
      }
      const key = bundle.groupKey(configuration);
      items = items.filter((item) => {
        const value = item.configuration?.[bundle.id];
        return value === undefined || bundle.groupKey(value) !== key;
      });
      resolvedInput = bundle.resize(configuration, resize.quantity);
      if (resize.selection !== undefined) {
        if (!bundle.canEdit || !(await bundle.canEdit(configuration))) {
          throw new CmsError("This bundle cannot be edited in the cart.", "CONFLICT");
        }
        resolvedInput = { ...resolvedInput, selection: resize.selection };
      }
    }
    if (!resolvedInput) {
      throw new CmsError("Bundle request is invalid.", "INTERNAL");
    }
    const lines = await bundle.resolve(resolvedInput);
    if (
      !lines.length ||
      lines.length > 100 ||
      new Set(lines.map((line) => line.variantId)).size !== lines.length ||
      lines.some((line) => !Number.isSafeInteger(line.quantity) || line.quantity < 1)
    ) {
      throw new CmsError("Bundle components are invalid.", "CONFLICT");
    }
    if (lines.some((line) => items.some((item) => item.variantId === line.variantId))) {
      throw new CmsError("A bundle component already appears in this cart.", "CONFLICT", {
        reason: "BUNDLE_VARIANT_CONFLICT",
      });
    }
    for (const line of lines) {
      const selection = await loadConfiguredCatalogSelection(
        line.variantId,
        line.quantity,
        { requestedCurrency: current.selectedCurrency, attributeTermIds: line.attributeTermIds },
        line.configuration,
        pricingExtensions,
      );
      const item = await priceConfiguredItem(
        selection.item,
        line.configuration,
        pricingExtensions,
        undefined,
        owner,
      );
      if (items.some((other) => other.currency !== item.currency)) {
        throw new CmsError("A cart can only contain one currency.", "CONFLICT");
      }
      if (
        selection.soldIndividually &&
        items
          .filter((other) => other.productId === item.productId)
          .reduce((count, other) => count + other.quantity, item.quantity) > 1
      ) {
        throw new CmsError("This product can only be purchased once per order.", "CONFLICT");
      }
      items.push(item);
    }
    await validateCommerce(extensions, "cart", items, request);
    try {
      await commitCartItems(id, current, items);
      return await viewUpdatedCart(name, owner, current, items);
    } catch (error) {
      if (!isCmsError(error) || error.code !== "CONFLICT") {
        throw error;
      }
    }
  }
  throw new CmsError("The cart changed. Retry the operation.", "CONFLICT");
}

/** Replace a complete bundle at the requested quantity in one cart revision. */
export function setCartBundleQuantity(
  name: string,
  owner: string,
  variantId: string,
  quantity: number,
  request: Request,
  bundle: CommerceCartBundleExtension,
  extensions?: Array<CommerceValidationExtension>,
  pricingExtensions?: Array<CommerceItemPricingExtension>,
) {
  return changeCartBundle(name, owner, undefined, request, bundle, extensions, pricingExtensions, {
    variantId,
    quantity,
  });
}

/** Replace the selections of an existing bundle in one cart revision. */
export function editCartBundle(
  name: string,
  owner: string,
  input: { variantId: string; quantity: number; selection: JsonValue },
  request: Request,
  bundle: CommerceCartBundleExtension,
  extensions?: Array<CommerceValidationExtension>,
  pricingExtensions?: Array<CommerceItemPricingExtension>,
) {
  return changeCartBundle(
    name,
    owner,
    undefined,
    request,
    bundle,
    extensions,
    pricingExtensions,
    input,
  );
}

/** Remove the entire bundle using one of its cart variants as the handle. */
export async function removeCartBundle(
  name: string,
  owner: string,
  variantId: string,
  request: Request,
  bundle: CommerceCartBundleExtension,
) {
  const id = cartId(name, owner);
  for (let attempt = 0; attempt < 3; attempt++) {
    const current = await readCart(id);
    const configuration = current.items.find((item) => item.variantId === variantId)
      ?.configuration?.[bundle.id];
    if (configuration === undefined) {
      throw new CmsError("Bundle cart item not found.", "NOT_FOUND");
    }
    const key = bundle.groupKey(configuration);
    const items = current.items.filter((item) => {
      const value = item.configuration?.[bundle.id];
      return value === undefined || bundle.groupKey(value) !== key;
    });
    try {
      await commitCartItems(id, current, items);
      return await viewUpdatedCart(name, owner, current, items);
    } catch (error) {
      if (!isCmsError(error) || error.code !== "CONFLICT") {
        throw error;
      }
    }
  }
  throw new CmsError("The cart changed. Retry the operation.", "CONFLICT");
}

export async function addGroupedCartItems(
  name: string,
  owner: string,
  groupId: string,
  selections: ReadonlyArray<{ variantId: string; quantity: number }>,
  request: Request,
  extensions?: Array<CommerceValidationExtension>,
  pricingExtensions?: Array<CommerceItemPricingExtension>,
) {
  return addSimpleCartItems(
    name,
    owner,
    { groupId },
    selections,
    request,
    extensions,
    pricingExtensions,
  );
}

/** Add a resolved simple product using the same cart validation and revision checks as groups. */
export async function addSimpleProductCartItem(
  name: string,
  owner: string,
  productId: string,
  variantId: string,
  request: Request,
  extensions?: Array<CommerceValidationExtension>,
  pricingExtensions?: Array<CommerceItemPricingExtension>,
) {
  return addSimpleCartItems(
    name,
    owner,
    { productId },
    [{ variantId, quantity: 1 }],
    request,
    extensions,
    pricingExtensions,
  );
}

/** Add a server-resolved variation using the same revision-checked cart write. */
export async function addSelectedProductCartItem(
  name: string,
  owner: string,
  productId: string,
  terms: Array<string>,
  request: Request,
  extensions?: Array<CommerceValidationExtension>,
  pricingExtensions?: Array<CommerceItemPricingExtension>,
) {
  const match = await resolveCatalogVariation(productId, terms);
  if (!match) {
    throw new CmsError("This variation is unavailable.", "CONFLICT");
  }
  return addSimpleCartItems(
    name,
    owner,
    { productId, selectionTerms: terms },
    [{ variantId: match.id, quantity: 1 }],
    request,
    extensions,
    pricingExtensions,
  );
}

/** Add one of each saved simple product in a single cart revision. */
export async function addSimpleProductsCartItems(
  name: string,
  owner: string,
  selections: Array<{ productId: string; variantId: string }>,
  request: Request,
  extensions?: Array<CommerceValidationExtension>,
  pricingExtensions?: Array<CommerceItemPricingExtension>,
) {
  return addSimpleCartItems(
    name,
    owner,
    { products: selections },
    selections.map(({ variantId }) => ({ variantId, quantity: 1 })),
    request,
    extensions,
    pricingExtensions,
  );
}

/** Add server-resolved saved products and their choices in one cart revision. */
export type CartMoveCommit = (input: {
  cartKey: string;
  current: Awaited<ReturnType<typeof readOwnedCart>>;
  items: Array<CartItem>;
}) => Promise<void>;

export async function addSelectedProductsCartItems(
  name: string,
  owner: string,
  selections: Array<{ productId: string; variantId: string; selectionTerms?: Array<string> }>,
  request: Request,
  extensions?: Array<CommerceValidationExtension>,
  pricingExtensions?: Array<CommerceItemPricingExtension>,
  commitMove?: CartMoveCommit,
) {
  return addSimpleCartItems(
    name,
    owner,
    { products: selections },
    selections.map(({ variantId }) => ({ variantId, quantity: 1 })),
    request,
    extensions,
    pricingExtensions,
    commitMove,
  );
}

async function addSimpleCartItems(
  name: string,
  owner: string,
  source:
    | { groupId: string }
    | { productId: string; selectionTerms?: Array<string> }
    | { products: Array<{ productId: string; variantId: string; selectionTerms?: Array<string> }> },
  selections: ReadonlyArray<{ variantId: string; quantity: number }>,
  request: Request,
  extensions?: Array<CommerceValidationExtension>,
  pricingExtensions?: Array<CommerceItemPricingExtension>,
  commitMove?: CartMoveCommit,
) {
  if (
    !selections.length ||
    selections.length > 100 ||
    new Set(selections.map(({ variantId }) => variantId)).size !== selections.length ||
    selections.some(({ quantity }) => !Number.isSafeInteger(quantity) || quantity < 1)
  ) {
    throw new CmsError("Choose distinct products with positive quantities.", "CONFLICT");
  }
  const id = cartId(name, owner);
  for (let attempt = 0; attempt < 3; attempt++) {
    let members: Array<string>;
    if ("groupId" in source) {
      const group = await getAs(
        systemContext("Verify published grouped product membership", { mode: "live" }),
        {
          collection: productCollection.name,
          id: source.groupId,
          populate: false,
        },
      );
      const groupedProducts = group?.doc.groupedProducts;
      if (
        group?.doc.published !== true ||
        group.doc.productType !== "grouped" ||
        !Array.isArray(groupedProducts) ||
        !groupedProducts.every((member): member is string => typeof member === "string")
      ) {
        throw new CmsError("Grouped product not found.", "NOT_FOUND");
      }
      members = groupedProducts;
    } else if ("products" in source) {
      members = source.products.map(({ productId }) => productId);
    } else {
      members = [source.productId];
    }
    const current = await readCart(id);
    const items = [...current.items];
    for (const selection of selections) {
      const index = items.findIndex((line) => line.variantId === selection.variantId);
      const productSelection =
        "products" in source
          ? source.products.find(({ variantId }) => variantId === selection.variantId)
          : undefined;
      const terms =
        "selectionTerms" in source ? source.selectionTerms : productSelection?.selectionTerms;
      const selectedProductId =
        "productId" in source ? source.productId : productSelection?.productId;
      const match =
        terms && selectedProductId ? await resolveCatalogVariation(selectedProductId, terms) : null;
      if (
        terms &&
        (!match ||
          match.id !== selection.variantId ||
          (index >= 0 &&
            JSON.stringify(items[index].attributeTermIds ?? []) !==
              JSON.stringify(match.requiresSelection ? [...terms].sort() : [])))
      ) {
        throw new CmsError(
          "This variation selection changed or conflicts with the cart.",
          "CONFLICT",
          {
            reason: "VARIATION_SELECTION_CONFLICT",
          },
        );
      }
      const quantity = (index < 0 ? 0 : items[index].quantity) + selection.quantity;
      if (!Number.isSafeInteger(quantity)) {
        throw new CmsError("Invalid quantity.", "CONFLICT");
      }
      const resolved = await loadCatalogSelection(selection.variantId, quantity, {
        attributeTermIds: match?.requiresSelection ? terms : undefined,
        requestedCurrency: current.selectedCurrency,
      });
      const priced = await priceConfiguredItem(
        resolved.item,
        index >= 0 ? items[index].configuration : undefined,
        pricingExtensions,
        undefined,
        owner,
      );
      const child = await getAs(
        systemContext("Verify simple cart product type", { mode: "live" }),
        {
          collection: productCollection.name,
          id: resolved.item.productId,
          populate: false,
        },
      );
      if (
        !members.includes(resolved.item.productId) ||
        ("products" in source &&
          !source.products.some(
            ({ productId, variantId }) =>
              productId === resolved.item.productId && variantId === selection.variantId,
          )) ||
        child?.doc.published !== true ||
        (terms
          ? child.doc.productType !== "variable"
          : child.doc.productType !== undefined && child.doc.productType !== "simple")
      ) {
        throw new CmsError("This simple product is unavailable.", "NOT_FOUND");
      }
      if (items.some((line) => line.currency !== resolved.item.currency)) {
        throw new CmsError("A cart can only contain one currency.", "CONFLICT");
      }
      if (
        resolved.soldIndividually &&
        items
          .filter(
            (line) =>
              line.productId === resolved.item.productId && line.variantId !== selection.variantId,
          )
          .reduce((sum, line) => sum + line.quantity, quantity) > 1
      ) {
        throw new CmsError("This product can only be purchased once per order.", "CONFLICT", {
          reason: "SOLD_INDIVIDUALLY",
        });
      }
      if (index < 0) {
        items.push(priced);
      } else {
        items[index] = priced;
      }
    }
    await validateCommerce(extensions, "cart", items, request);
    if (commitMove) {
      await commitMove({ cartKey: id, current, items });
      return cartView(
        name,
        owner,
        items,
        current.couponCodes,
        current.checkoutDestination,
        current.shippingMethodId,
        current.billingDestination,
        current.selectedCurrency,
      );
    }
    try {
      await commitDocument(
        cartCollection.name,
        id,
        {
          items,
          ...(current.couponCodes.length > 0
            ? { couponCode: current.couponCodes[0], couponCodes: current.couponCodes }
            : null),
          ...(current.billingDestination
            ? { billingDestination: current.billingDestination }
            : null),
          ...(current.checkoutDestination
            ? { checkoutDestination: current.checkoutDestination }
            : null),
          ...(current.shippingMethodId ? { shippingMethodId: current.shippingMethodId } : null),
          ...(current.selectedCurrency ? { selectedCurrency: current.selectedCurrency } : null),
          published: false,
        },
        {
          actor: "tancommerce-cart",
          expectedRevision: current.revision,
          expectedPendingVersion: 0,
          ctx: context,
        },
      );
      return await cartView(
        name,
        owner,
        items,
        current.couponCodes,
        current.checkoutDestination,
        current.shippingMethodId,
        current.billingDestination,
        current.selectedCurrency,
      );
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
  requestedTermIds?: Array<string>,
  pricingExtensions?: Array<CommerceItemPricingExtension>,
  requestedConfiguration?: CommerceItemConfiguration,
  bundle?: CommerceCartBundleExtension,
) {
  const id = cartId(name, owner);

  for (let attempt = 0; attempt < 3; attempt++) {
    const current = await readCart(id);
    const existingIndex = current.items.findIndex((line) => line.variantId === variantId);
    const existing = current.items[existingIndex];
    if (bundle && existing?.configuration?.[bundle.id] !== undefined) {
      throw new CmsError("Update or remove the complete bundle.", "CONFLICT", {
        reason: "BUNDLE_GROUP_REQUIRED",
      });
    }
    if (requestedTermIds && quantity > 0) {
      const parsed = variationTermIdsSchema.safeParse(requestedTermIds);
      const resolved =
        parsed.success && existing !== undefined
          ? await resolveCatalogVariation(existing.productId, parsed.data)
          : null;
      if (
        existing &&
        (!resolved ||
          resolved.id !== variantId ||
          JSON.stringify(existing.attributeTermIds ?? []) !==
            JSON.stringify([...requestedTermIds].sort()))
      ) {
        throw new CmsError(
          "This variation already has a different selection in the cart.",
          "CONFLICT",
          {
            reason: "VARIATION_SELECTION_CONFLICT",
          },
        );
      }
      if (!parsed.success) {
        throw new CmsError("Invalid variation selection.", "CONFLICT");
      }
      if (!existing) {
        const candidate = await loadCatalogSelection(variantId, quantity, {
          attributeTermIds: parsed.data,
        });
        const match = await resolveCatalogVariation(candidate.item.productId, parsed.data);
        if (!match || match.id !== variantId) {
          throw new CmsError("Invalid variation selection.", "CONFLICT");
        }
      }
    }
    const selection =
      quantity === 0
        ? null
        : await loadConfiguredCatalogSelection(
            variantId,
            quantity,
            {
              attributeTermIds: requestedTermIds ?? existing?.attributeTermIds,
              requestedCurrency: current.selectedCurrency,
            },
            requestedConfiguration ?? existing?.configuration,
            pricingExtensions,
          );
    const item = selection
      ? await priceConfiguredItem(
          selection.item,
          requestedConfiguration ?? existing?.configuration,
          pricingExtensions,
          undefined,
          owner,
        )
      : null;
    const items = current.items.filter((line) => line.variantId !== variantId);
    if (!item && items.length === current.items.length) {
      return await cartView(
        name,
        owner,
        items,
        current.couponCodes,
        current.checkoutDestination,
        current.shippingMethodId,
        current.billingDestination,
        current.selectedCurrency,
      );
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
      if (
        selection?.soldIndividually &&
        items
          .filter((line) => line.productId === item.productId)
          .reduce((total, line) => total + line.quantity, 0) > 1
      ) {
        throw new CmsError("This product can only be purchased once per order.", "CONFLICT", {
          reason: "SOLD_INDIVIDUALLY",
        });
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
          ...(current.couponCodes.length > 0
            ? { couponCode: current.couponCodes[0], couponCodes: current.couponCodes }
            : null),
          ...(current.billingDestination
            ? { billingDestination: current.billingDestination }
            : null),
          ...(current.checkoutDestination
            ? { checkoutDestination: current.checkoutDestination }
            : null),
          ...(items.length > 0 && current.shippingMethodId
            ? { shippingMethodId: current.shippingMethodId }
            : null),
          ...(current.selectedCurrency ? { selectedCurrency: current.selectedCurrency } : null),
          published: false,
        },
        {
          actor: "tancommerce-cart",
          expectedRevision: current.revision,
          expectedPendingVersion: 0,
          ctx: context,
        },
      );
      return await cartView(
        name,
        owner,
        items,
        current.couponCodes,
        current.checkoutDestination,
        items.length > 0 ? current.shippingMethodId : undefined,
        current.billingDestination,
        current.selectedCurrency,
      );
    } catch (error) {
      if (!isCmsError(error) || error.code !== "CONFLICT") {
        throw error;
      }
    }
  }
  throw new CmsError("The cart changed. Retry the operation.", "CONFLICT");
}

export async function setCartCurrency(
  name: string,
  owner: string,
  currency: (typeof catalogCurrencies)[number],
  request: Request,
  extensions?: Array<CommerceValidationExtension>,
  pricingExtensions?: Array<CommerceItemPricingExtension>,
): Promise<Cart> {
  const id = cartId(name, owner);
  for (let attempt = 0; attempt < 3; attempt++) {
    const current = await readCart(id);
    const items = await Promise.all(
      current.items.map(async ({ variantId, quantity, attributeTermIds, configuration }) =>
        priceConfiguredItem(
          (
            await loadConfiguredCatalogSelection(
              variantId,
              quantity,
              {
                attributeTermIds,
                requestedCurrency: currency,
              },
              configuration,
              pricingExtensions,
            )
          ).item,
          configuration,
          pricingExtensions,
          undefined,
          owner,
        ),
      ),
    );
    await validateCommerce(extensions, "cart", items, request);
    try {
      await commitDocument(
        cartCollection.name,
        id,
        {
          items,
          selectedCurrency: currency,
          ...(current.couponCodes.length > 0
            ? { couponCode: current.couponCodes[0], couponCodes: current.couponCodes }
            : null),
          ...(current.billingDestination
            ? { billingDestination: current.billingDestination }
            : null),
          ...(current.checkoutDestination
            ? { checkoutDestination: current.checkoutDestination }
            : null),
          published: false,
        },
        {
          actor: "tancommerce-cart",
          expectedRevision: current.revision,
          expectedPendingVersion: 0,
          ctx: context,
        },
      );
    } catch (error) {
      if (!isCmsError(error) || error.code !== "CONFLICT") {
        throw error;
      }
      continue;
    }
    return getCart(name, owner);
  }
  throw new CmsError("The cart changed. Retry the operation.", "CONFLICT");
}

export async function updateCheckoutDestination(
  name: string,
  owner: string,
  checkoutDestination: CheckoutDestination | null,
) {
  const id = cartId(name, owner);
  for (let attempt = 0; attempt < 3; attempt++) {
    const current = await readCart(id);
    if (
      JSON.stringify(current.checkoutDestination ?? null) === JSON.stringify(checkoutDestination)
    ) {
      return await cartView(
        name,
        owner,
        current.items,
        current.couponCodes,
        current.checkoutDestination,
        current.shippingMethodId,
        current.billingDestination,
        current.selectedCurrency,
      );
    }
    try {
      await commitDocument(
        cartCollection.name,
        id,
        {
          items: current.items,
          ...(current.couponCodes.length > 0
            ? { couponCode: current.couponCodes[0], couponCodes: current.couponCodes }
            : null),
          ...(current.billingDestination
            ? { billingDestination: current.billingDestination }
            : null),
          ...(checkoutDestination ? { checkoutDestination } : null),
          ...(current.selectedCurrency ? { selectedCurrency: current.selectedCurrency } : null),
          published: false,
        },
        {
          actor: "tancommerce-cart",
          expectedRevision: current.revision,
          expectedPendingVersion: 0,
          ctx: context,
        },
      );
      return await cartView(
        name,
        owner,
        current.items,
        current.couponCodes,
        checkoutDestination ?? undefined,
        undefined,
        current.billingDestination,
        current.selectedCurrency,
      );
    } catch (error) {
      if (!isCmsError(error) || error.code !== "CONFLICT") {
        throw error;
      }
    }
  }
  throw new CmsError("The cart changed. Retry the operation.", "CONFLICT");
}

export async function updateCheckoutBillingDestination(
  name: string,
  owner: string,
  billingDestination: CheckoutDestination | null,
) {
  const id = cartId(name, owner);
  for (let attempt = 0; attempt < 3; attempt++) {
    const current = await readCart(id);
    if (JSON.stringify(current.billingDestination ?? null) === JSON.stringify(billingDestination)) {
      return cartView(
        name,
        owner,
        current.items,
        current.couponCodes,
        current.checkoutDestination,
        current.shippingMethodId,
        current.billingDestination,
        current.selectedCurrency,
      );
    }
    try {
      await commitDocument(
        cartCollection.name,
        id,
        {
          items: current.items,
          ...(current.couponCodes.length > 0
            ? { couponCode: current.couponCodes[0], couponCodes: current.couponCodes }
            : null),
          ...(billingDestination ? { billingDestination } : null),
          ...(current.checkoutDestination
            ? { checkoutDestination: current.checkoutDestination }
            : null),
          ...(current.shippingMethodId ? { shippingMethodId: current.shippingMethodId } : null),
          ...(current.selectedCurrency ? { selectedCurrency: current.selectedCurrency } : null),
          published: false,
        },
        {
          actor: "tancommerce-cart",
          expectedRevision: current.revision,
          expectedPendingVersion: 0,
          ctx: context,
        },
      );
      return await cartView(
        name,
        owner,
        current.items,
        current.couponCodes,
        current.checkoutDestination,
        current.shippingMethodId,
        billingDestination ?? undefined,
      );
    } catch (error) {
      if (!isCmsError(error) || error.code !== "CONFLICT") {
        throw error;
      }
    }
  }
  throw new CmsError("The cart changed. Retry the operation.", "CONFLICT");
}

export async function updateCheckoutShippingMethod(
  name: string,
  owner: string,
  shippingMethodId: string | null,
) {
  const id = cartId(name, owner);
  for (let attempt = 0; attempt < 3; attempt++) {
    const current = await readCart(id);
    let selectedId: string | undefined;
    if (shippingMethodId !== null) {
      if (!current.checkoutDestination) {
        throw new CmsError("Set a checkout destination before selecting shipping.", "CONFLICT", {
          reason: "SHIPPING_DESTINATION_REQUIRED",
        });
      }
      const methods = await loadShippingMethodsForDestination(current.checkoutDestination);
      if (!methods.some((method) => method.id === shippingMethodId)) {
        throw new CmsError("The selected shipping method is unavailable.", "CONFLICT", {
          reason: "SHIPPING_METHOD_UNAVAILABLE",
        });
      }
      selectedId = shippingMethodId;
    }
    if (current.shippingMethodId === selectedId) {
      return await cartView(
        name,
        owner,
        current.items,
        current.couponCodes,
        current.checkoutDestination,
        selectedId,
        current.billingDestination,
        current.selectedCurrency,
      );
    }
    try {
      await commitDocument(
        cartCollection.name,
        id,
        {
          items: current.items,
          ...(current.couponCodes.length > 0
            ? { couponCode: current.couponCodes[0], couponCodes: current.couponCodes }
            : null),
          ...(current.billingDestination
            ? { billingDestination: current.billingDestination }
            : null),
          ...(current.checkoutDestination
            ? { checkoutDestination: current.checkoutDestination }
            : null),
          ...(selectedId ? { shippingMethodId: selectedId } : null),
          ...(current.selectedCurrency ? { selectedCurrency: current.selectedCurrency } : null),
          published: false,
        },
        {
          actor: "tancommerce-cart",
          expectedRevision: current.revision,
          expectedPendingVersion: 0,
          ctx: context,
        },
      );
      return await cartView(
        name,
        owner,
        current.items,
        current.couponCodes,
        current.checkoutDestination,
        selectedId,
        current.billingDestination,
        current.selectedCurrency,
      );
    } catch (error) {
      if (!isCmsError(error) || error.code !== "CONFLICT") {
        throw error;
      }
    }
  }
  throw new CmsError("The cart changed. Retry the operation.", "CONFLICT");
}

/**
 * Replace the items of a host-authorized UCP cart in one revision-checked write.
 * The host must bind name and owner to the private cart session before calling.
 * Wildcard variations require selections and are unsupported by this interface.
 */
export async function replaceUcpCartItems(
  name: string,
  owner: string,
  mode: "create" | "replace",
  input: ReadonlyArray<{ variantId: string; quantity: number }>,
  request: Request,
  extensions?: Array<CommerceValidationExtension>,
) {
  const selections = z
    .array(
      z.strictObject({
        variantId: z.string().min(1).max(200),
        quantity: z.int().positive().safe(),
      }),
    )
    .min(1)
    .max(100)
    .safeParse(input);
  if (
    !name.trim() ||
    !owner.trim() ||
    (mode !== "create" && mode !== "replace") ||
    !selections.success ||
    new Set(selections.data.map((line) => line.variantId)).size !== selections.data.length
  ) {
    throw new CmsError("Invalid UCP cart items.", "CONFLICT");
  }
  const id = cartId(name, owner);
  const current = await readCart(id);
  if (
    (mode === "create" && current.revision !== 0) ||
    (mode === "replace" && current.revision === 0)
  ) {
    throw new CmsError("The cart is unavailable for this operation.", "CONFLICT");
  }
  const items: Array<CartItem> = [];
  const individualProducts = new Set<string>();
  for (const line of selections.data) {
    const resolved = await loadCatalogSelection(line.variantId, line.quantity);
    const product = await getAs(
      systemContext("Verify UCP cart product visibility", { mode: "live" }),
      {
        collection: productCollection.name,
        id: resolved.item.productId,
        populate: false,
      },
    );
    if (!product || product.doc.published !== true || product.doc.catalogVisibility === "hidden") {
      throw new CmsError("Product variant not found.", "NOT_FOUND");
    }
    if (items.some((item) => item.currency !== resolved.item.currency)) {
      throw new CmsError("A cart can only contain one currency.", "CONFLICT");
    }
    if (resolved.soldIndividually) {
      individualProducts.add(resolved.item.productId);
    }
    items.push(resolved.item);
  }
  for (const product of individualProducts) {
    const count = items
      .filter((item) => item.productId === product)
      .reduce((total, item) => total + BigInt(item.quantity), 0n);
    if (count > 1n) {
      throw new CmsError("This product can only be purchased once per order.", "CONFLICT", {
        reason: "SOLD_INDIVIDUALLY",
      });
    }
  }
  await validateCommerce(extensions, "cart", items, request);
  await commitDocument(
    cartCollection.name,
    id,
    {
      items,
      ...(current.couponCodes.length
        ? { couponCode: current.couponCodes[0], couponCodes: current.couponCodes }
        : null),
      ...(current.billingDestination ? { billingDestination: current.billingDestination } : null),
      ...(current.checkoutDestination
        ? { checkoutDestination: current.checkoutDestination }
        : null),
      ...(current.shippingMethodId ? { shippingMethodId: current.shippingMethodId } : null),
      published: false,
    },
    {
      actor: "tancommerce-cart",
      expectedRevision: current.revision,
      expectedPendingVersion: 0,
      ctx: context,
    },
  );
  return cartView(
    name,
    owner,
    items,
    current.couponCodes,
    current.checkoutDestination,
    current.shippingMethodId,
    current.billingDestination,
  );
}
