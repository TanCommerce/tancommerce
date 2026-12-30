import { CmsError, defineOp, definePlugin } from "@tanstack/cms-core";
import { getAs, listAs, systemContext } from "@tanstack/cms-core/server";
import { z } from "zod";
import { loadCatalogSelection } from "tancommerce";
import {
  parseProductBundleDocument,
  productBundleCollection,
  productBundlesDefinition,
} from "./definition.ts";
import { productBundleSelectionSchema, resolveProductBundle } from "./rules.ts";
import type { BundleVariant, ProductBundle } from "./rules.ts";

import { wooBundleImportOps } from "./woo-import-ops.ts";
import type { BundleImportAuthorization } from "./woo-import-ops.ts";

const privateContext = systemContext("Read merchant product bundle configuration");
const live = systemContext("Verify public bundle products", { mode: "live" });
const productInput = z.strictObject({ productId: z.string().min(1).max(200) });

/** Read one private configuration for a published, visible bundle product. */
export async function loadProductBundle(productId: string): Promise<ProductBundle> {
  productInput.parse({ productId });
  const product = await getAs(live, { collection: "product", id: productId, populate: false });
  if (
    product?.doc.published !== true ||
    product.doc.productType !== "bundle" ||
    product.doc.catalogVisibility === "hidden"
  ) {
    throw new CmsError("Bundle product not found.", "NOT_FOUND");
  }
  let configuration: ProductBundle | undefined;
  let cursor: string | undefined;
  const cursors = new Set<string>();
  do {
    const page = await listAs(privateContext, {
      collection: productBundleCollection.name,
      cursor,
      limit: 100,
      populate: false,
    });
    for (const record of page.items) {
      if (record.doc.productId !== productId) {
        continue;
      }
      if (configuration) {
        throw new CmsError("Bundle configuration is ambiguous.", "INTERNAL");
      }
      try {
        configuration = parseProductBundleDocument(record.doc);
      } catch {
        throw new CmsError("Bundle configuration is invalid.", "INTERNAL");
      }
    }
    cursor = page.nextCursor ?? undefined;
    if (cursor && cursors.has(cursor)) {
      throw new CmsError("Bundle configuration could not be enumerated.", "INTERNAL");
    }
    if (cursor) {
      cursors.add(cursor);
    }
  } while (cursor);
  if (!configuration) {
    throw new CmsError("Bundle configuration not found.", "NOT_FOUND");
  }
  const productIds = [...new Set(configuration.components.map((component) => component.productId))];
  for (let offset = 0; offset < productIds.length; offset += 8) {
    const batch = await Promise.all(
      productIds.slice(offset, offset + 8).map(async (id) => ({
        id,
        record: await getAs(live, { collection: "product", id, populate: false }),
      })),
    );
    if (
      batch.some(
        ({ id, record }) =>
          id === productId ||
          record?.doc.published !== true ||
          (record.doc.productType !== undefined &&
            record.doc.productType !== "simple" &&
            record.doc.productType !== "variable"),
      )
    ) {
      throw new CmsError("A bundle component is unavailable.", "CONFLICT");
    }
  }
  const references = configuration.components.flatMap((component) =>
    (component.variantIds ?? []).map((id) => ({ id, productId: component.productId })),
  );
  if (references.length > 200) {
    throw new CmsError("Bundle variant configuration exceeds the supported limit.", "CONFLICT");
  }
  for (let offset = 0; offset < references.length; offset += 8) {
    const batch = await Promise.all(
      references.slice(offset, offset + 8).map(async ({ id, productId: owner }) => ({
        owner,
        record: await getAs(live, { collection: "product_variant", id, populate: false }),
      })),
    );
    if (
      batch.some(
        ({ owner, record }) =>
          record?.doc.published !== true ||
          record.doc.isActive === false ||
          record.doc.product !== owner,
      )
    ) {
      throw new CmsError("A bundle variant is unavailable.", "CONFLICT");
    }
  }
  return configuration;
}

/**
 * Produce a server-only bundle quote from live catalog prices and stock.
 * Checkout must still lock and revalidate all competing cart and stock claims.
 */
export async function quoteProductBundle(productId: string, selection: unknown, quantity: number) {
  const bundle = await loadProductBundle(productId);
  const parsed = productBundleSelectionSchema.safeParse(selection);
  if (!parsed.success) {
    throw new CmsError("Bundle selections are invalid.", "CONFLICT");
  }
  const components = new Map(bundle.components.map((component) => [component.key, component]));
  const termsByVariant = new Map<string, Array<string> | undefined>();
  for (const entry of parsed.data) {
    const component = components.get(entry.key);
    if (
      !component?.visible ||
      (component.variantIds && !component.variantIds.includes(entry.variantId))
    ) {
      throw new CmsError("Bundle selections are invalid.", "CONFLICT");
    }
    const previous = termsByVariant.get(entry.variantId);
    if (
      termsByVariant.has(entry.variantId) &&
      JSON.stringify(previous ?? []) !== JSON.stringify(entry.attributeTermIds ?? [])
    ) {
      throw new CmsError("A bundle variant has conflicting selections.", "CONFLICT");
    }
    termsByVariant.set(entry.variantId, entry.attributeTermIds);
  }
  for (const component of bundle.components) {
    if (!component.visible && component.variantIds?.[0]) {
      const variantId = component.variantIds[0];
      const terms = component.fixedAttributeTermIds;
      if (
        termsByVariant.has(variantId) &&
        JSON.stringify(termsByVariant.get(variantId) ?? []) !== JSON.stringify(terms ?? [])
      ) {
        throw new CmsError("A bundle variant has conflicting selections.", "CONFLICT");
      }
      termsByVariant.set(variantId, terms);
    }
  }
  const variants: Array<BundleVariant> = [];
  for (const [id, attributeTermIds] of termsByVariant) {
    try {
      const { item } = await loadCatalogSelection(id, 1, {
        requestedCurrency: bundle.currency,
        attributeTermIds,
      });
      if (attributeTermIds && !item.attributeTermIds) {
        throw new Error("Unexpected attribute selection.");
      }
      const product = await getAs(live, {
        collection: "product",
        id: item.productId,
        populate: false,
      });
      if (product?.doc.productType !== "simple" && product?.doc.productType !== "variable") {
        throw new Error("Unsupported bundle component.");
      }
      variants.push({
        id,
        productId: item.productId,
        productType: product.doc.productType,
        currency: item.currency,
        unitAmount: item.unitAmount,
      });
    } catch {
      throw new CmsError("A bundle component is unavailable.", "CONFLICT");
    }
  }
  let resolved: ReturnType<typeof resolveProductBundle>;
  try {
    resolved = resolveProductBundle(bundle, parsed.data, variants, quantity);
  } catch {
    throw new CmsError("Bundle selections are invalid or unavailable.", "CONFLICT");
  }
  const pools = new Map<string, { quantity: number; available: number }>();
  for (const stock of resolved.stock) {
    try {
      const current = await loadCatalogSelection(stock.variantId, stock.quantity, {
        requestedCurrency: bundle.currency,
        attributeTermIds: termsByVariant.get(stock.variantId),
      });
      if (current.inventory !== null && current.backorders === "no") {
        const pool = current.stockProductId
          ? "product:" + current.stockProductId
          : "variant:" + stock.variantId;
        const prior = pools.get(pool);
        const requested = (prior?.quantity ?? 0) + stock.quantity;
        if (requested > current.inventory) {
          throw new Error("Insufficient shared stock.");
        }
        pools.set(pool, { quantity: requested, available: current.inventory });
      }
    } catch {
      throw new CmsError(
        "A bundle component has insufficient stock or is unavailable.",
        "CONFLICT",
      );
    }
  }
  const visibleKeys = new Set(
    bundle.components.filter((component) => component.visible).map((component) => component.key),
  );
  return {
    ...resolved,
    components: resolved.components.map((component) => {
      const attributeTermIds = termsByVariant.get(component.variantId);
      return { ...component, ...(attributeTermIds ? { attributeTermIds } : null) };
    }),
    visibleComponents: resolved.components
      .filter((component) => visibleKeys.has(component.key))
      .map((component) => {
        const attributeTermIds = termsByVariant.get(component.variantId);
        return { ...component, ...(attributeTermIds ? { attributeTermIds } : null) };
      }),
  };
}

export function productBundlesCms(options: { authorizeImport?: BundleImportAuthorization } = {}) {
  return definePlugin({
    definition: productBundlesDefinition,
    runtime: {
      ops: [
        ...(options.authorizeImport ? wooBundleImportOps(options.authorizeImport) : []),
        defineOp({
          name: "tancommerceQuoteProductBundle",
          method: "GET",
          access: "public",
          description:
            "Preview the server-priced visible bundle selection without reserving stock.",
          input: z.strictObject({
            productId: z.string().min(1).max(200),
            quantity: z.int().min(1).max(1000),
            selection: productBundleSelectionSchema,
          }),
          async run(input) {
            const { productId, quantity, selection } = z
              .object({
                productId: z.string().min(1).max(200),
                quantity: z.int().min(1).max(1000),
                selection: productBundleSelectionSchema,
              })
              .parse(input);
            const quote = await quoteProductBundle(productId, selection, quantity);
            return {
              currency: quote.currency,
              amount: quote.amount,
              components: quote.visibleComponents,
            };
          },
        }),
        defineOp({
          name: "tancommerceGetProductBundle",
          method: "GET",
          access: "public",
          description: "Read the visible configuration of a published bundle.",
          input: productInput,
          async run(input) {
            const { productId } = productInput.parse(input);
            const bundle = await loadProductBundle(productId);
            const hiddenUnits = bundle.components
              .filter((component) => !component.visible)
              .reduce((sum, component) => sum + component.min, 0);
            return {
              currency: bundle.currency,
              layout: bundle.layout,
              cartEditing: bundle.cartEditing,
              baseAmount: bundle.baseAmount,
              minItems:
                bundle.minItems === undefined ? null : Math.max(0, bundle.minItems - hiddenUnits),
              maxItems: bundle.maxItems === undefined ? null : bundle.maxItems - hiddenUnits,
              components: bundle.components.filter((component) => component.visible),
            };
          },
        }),
      ],
      eventHandlers: [],
      blockTypes: [],
      fieldTypes: [],
    },
  });
}

export {
  createProductBundleOrderPlan,
  productBundleSchema,
  productBundleSelectionSchema,
  resolveProductBundle,
} from "./rules.ts";
export type { ProductBundle, BundleVariant } from "./rules.ts";
export { productBundleCollection, productBundlesDefinition } from "./definition.ts";

export { productBundlesCheckout } from "./checkout.ts";

export { describeProductBundleOrderLine } from "./order-description.ts";

export { importWooProductBundle } from "./woo-import.ts";

export type { BundleImportAuthorization } from "./woo-import-ops.ts";
