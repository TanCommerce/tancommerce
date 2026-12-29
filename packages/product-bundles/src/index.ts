import { CmsError, defineOp, definePlugin } from "@tanstack/cms-core";
import { getAs, listAs, systemContext } from "@tanstack/cms-core/server";
import { z } from "zod";
import { productBundleCollection, productBundlesDefinition } from "./definition.ts";
import { productBundleSchema } from "./rules.ts";
import type { ProductBundle } from "./rules.ts";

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
      const parsed = productBundleSchema.safeParse(record.doc.configuration);
      if (!parsed.success) {
        throw new CmsError("Bundle configuration is invalid.", "INTERNAL");
      }
      configuration = parsed.data;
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

export function productBundlesCms() {
  return definePlugin({
    definition: productBundlesDefinition,
    runtime: {
      ops: [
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
  productBundleSchema,
  productBundleSelectionSchema,
  resolveProductBundle,
} from "./rules.ts";
export type { ProductBundle, BundleVariant } from "./rules.ts";
export { productBundleCollection, productBundlesDefinition } from "./definition.ts";
