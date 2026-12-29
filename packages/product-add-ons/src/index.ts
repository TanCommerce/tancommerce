import { CmsError, defineOp, definePlugin } from "@tanstack/cms-core";
import { getAs, listAs, systemContext } from "@tanstack/cms-core/server";
import { z } from "zod";
import { createHash } from "node:crypto";
import type { CommerceItemPricingExtension } from "tancommerce";
import { addOnGroupCollection, productAddOnsDefinition } from "./definition.ts";
import { addOnDescriptionText, parseAddOnDescription } from "./description.ts";
import {
  addOnGroupSchema,
  applicableAddOnGroups,
  resolveAddOns,
  readAddOnPricingSelections,
  snapshotAddOnSelections,
} from "./rules.ts";
import type { AddOnGroup } from "./rules.ts";

const context = systemContext("Read merchant product add-on configuration");
const live = systemContext("Verify the public product for add-ons", { mode: "live" });
const productInput = z.strictObject({ productId: z.string().min(1).max(200) });

/** Load the complete merchant configuration without exposing private group metadata. */
export async function loadProductAddOnGroups(productId: string): Promise<Array<AddOnGroup>> {
  const product = await getAs(live, { collection: "product", id: productId, populate: false });
  if (
    !product ||
    product.doc.published !== true ||
    product.doc.catalogVisibility === "hidden" ||
    product.doc.productType === "external"
  ) {
    throw new CmsError("Product not found.", "NOT_FOUND");
  }
  const categories = z.array(z.string().min(1).max(200)).safeParse(product.doc.categories ?? []);
  if (!categories.success) {
    throw new CmsError("Product add-on configuration is unavailable.", "INTERNAL");
  }
  const groups: Array<AddOnGroup> = [];
  const cursors = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await listAs(context, {
      collection: addOnGroupCollection.name,
      cursor,
      limit: 100,
      populate: false,
    });
    for (const record of page.items) {
      if (record.doc.enabled !== true) {
        continue;
      }
      const parsed = addOnGroupSchema.safeParse({
        id: record.id,
        name: record.doc.name,
        scope: record.doc.scope,
        ...(record.doc.productId ? { productId: record.doc.productId } : null),
        categoryIds: record.doc.categoryIds ?? [],
        excludeGlobal: record.doc.excludeGlobal ?? false,
        enabled: true,
        position: record.doc.position ?? 0,
        fields: record.doc.fields,
      });
      if (!parsed.success) {
        throw new CmsError("Product add-on configuration is invalid.", "INTERNAL");
      }
      groups.push(parsed.data);
    }
    cursor = page.nextCursor ?? undefined;
    if (cursor && cursors.has(cursor)) {
      throw new CmsError("Product add-on configuration could not be enumerated.", "INTERNAL");
    }
    if (cursor) {
      cursors.add(cursor);
    }
  } while (cursor);
  try {
    return applicableAddOnGroups(groups, productId, categories.data);
  } catch {
    throw new CmsError("Product add-on configuration is ambiguous.", "INTERNAL");
  }
}

export function productAddOnsCms() {
  return definePlugin({
    definition: productAddOnsDefinition,
    runtime: {
      ops: [
        defineOp({
          name: "tancommerceGetProductAddOns",
          method: "GET",
          access: "public",
          description: "Read the enabled add-on fields for a public product.",
          input: productInput,
          async run(input) {
            const { productId } = productInput.parse(input);
            return (await loadProductAddOnGroups(productId)).map(({ id, fields, position }) => ({
              id,
              position,
              fields: fields.map((field) => {
                const content = field.description?.includes("<")
                  ? parseAddOnDescription(field.description)
                  : undefined;
                const publicField = {
                  ...field,
                  ...(content
                    ? { description: addOnDescriptionText(content), descriptionContent: content }
                    : null),
                };
                return publicField.type !== "choice" && publicField.type !== "checkbox"
                  ? publicField
                  : {
                      ...publicField,
                      options: publicField.options.filter((option) => !option.hidden),
                    };
              }),
            }));
          },
        }),
      ],
      eventHandlers: [],
      blockTypes: [],
      fieldTypes: [],
    },
  });
}

/** Register with TanCommerce to validate and reprice add-ons on the server. */
export function productAddOnsPricing(options?: {
  displayPrices?: { cart?: boolean; order?: boolean };
}): CommerceItemPricingExtension {
  const display = {
    cart: options?.displayPrices?.cart === true,
    order: options?.displayPrices?.order === true,
  };
  return {
    id: "product-add-ons",
    async lockForCheckout(transaction) {
      if (!transaction.lockCollection) {
        throw new CmsError("Product add-on checkout requires storage locks.", "NOT_CONFIGURED");
      }
      await transaction.lockCollection(addOnGroupCollection.name);
    },
    async resolve({ item, configuration }) {
      const groups = await loadProductAddOnGroups(item.productId);
      try {
        const result = resolveAddOns(groups, readAddOnPricingSelections(configuration ?? []), item);
        return {
          adjustment: result.adjustment,
          ...(result.selections.length
            ? {
                configuration: snapshotAddOnSelections(groups, result.selections, {
                  ...display,
                  line: item,
                }),
              }
            : null),
          version: createHash("sha256")
            .update(JSON.stringify([groups, display]))
            .digest("hex"),
        };
      } catch {
        throw new CmsError("Product add-on selections are invalid or unavailable.", "CONFLICT", {
          reason: "PRODUCT_ADD_ONS_INVALID",
        });
      }
    },
  };
}

export {
  addOnGroupSchema,
  addOnSelectionsSchema,
  applicableAddOnGroups,
  resolveAddOns,
} from "./rules.ts";
export type { AddOnGroup } from "./rules.ts";

export { describeProductAddOnOrderLine } from "./rules.ts";
