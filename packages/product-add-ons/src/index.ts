import { CmsError, defineOp, definePlugin } from "@tanstack/cms-core";
import { getAs, listAs, systemContext } from "@tanstack/cms-core/server";
import { z } from "zod";
import { createHash } from "node:crypto";
import { readAuthorizedOrderLineConfiguration } from "tancommerce";
import type { CommerceItemPricingExtension } from "tancommerce";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { addOnGroupCollection, productAddOnsDefinition } from "./definition.ts";
import { wooAddOnImportOps } from "./woo-addon-import-ops.ts";
import type { AddOnImportAuthorization } from "./woo-addon-import-ops.ts";
export type { AddOnImportAuthorization } from "./woo-addon-import-ops.ts";
import { addOnDescriptionText, parseAddOnDescription } from "./description.ts";
import {
  addOnGroupSchema,
  applicableAddOnGroups,
  resolveAddOns,
  readAddOnPricingSelections,
  snapshotAddOnSelections,
  purchasedAddOnUpload,
} from "./rules.ts";
import type { AddOnGroup } from "./rules.ts";
import {
  readScopedOrderUpload,
  resolveScopedAddOnUpload,
  stageScopedAddOnUpload,
} from "./uploads.ts";
import type { AddOnUploadAdapter } from "./uploads.ts";
export type { AddOnUploadAdapter, AddOnUploadRecord } from "./uploads.ts";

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

export function productAddOnsCms(options?: { authorizeImport?: AddOnImportAuthorization }) {
  return definePlugin({
    definition: productAddOnsDefinition,
    runtime: {
      ops: [
        ...(options?.authorizeImport ? wooAddOnImportOps(options.authorizeImport) : []),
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
  uploads?: AddOnUploadAdapter;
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
    async resolve({ item, configuration, cartOwner }) {
      const groups = await loadProductAddOnGroups(item.productId);
      try {
        const selections = readAddOnPricingSelections(configuration ?? []);
        const uploads = new Map<string, { id: string; filename: string }>();
        for (const selection of selections) {
          const field = groups
            .find((group) => group.id === selection.groupId)
            ?.fields.find((field) => field.key === selection.fieldKey);
          if (field?.type !== "file") {
            continue;
          }
          if (!options?.uploads || !cartOwner) {
            throw new Error("Upload storage is unavailable.");
          }
          const upload = await resolveScopedAddOnUpload(
            options.uploads,
            {
              owner: cartOwner,
              productId: item.productId,
              groupId: selection.groupId,
              fieldKey: selection.fieldKey,
            },
            field,
            selection.value,
          );
          uploads.set(JSON.stringify([selection.groupId, selection.fieldKey]), upload);
        }
        const result = resolveAddOns(groups, selections, item, uploads);
        return {
          adjustment: result.adjustment,
          ...(result.selections.length
            ? {
                configuration: snapshotAddOnSelections(
                  groups,
                  result.selections,
                  {
                    ...display,
                    line: item,
                  },
                  uploads,
                ),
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

/** Stage an upload for an enabled field after the host authenticates the cart owner. */
export async function stageProductAddOnUpload(input: {
  adapter: AddOnUploadAdapter;
  owner: string;
  productId: string;
  groupId: string;
  fieldKey: string;
  file: File;
}) {
  const groups = await loadProductAddOnGroups(input.productId);
  const field = groups
    .find((group) => group.id === input.groupId)
    ?.fields.find((field) => field.key === input.fieldKey);
  if (field?.type !== "file" || !input.owner) {
    throw new CmsError("Product add-on upload is unavailable.", "CONFLICT");
  }
  try {
    return await stageScopedAddOnUpload(
      input.adapter,
      {
        owner: input.owner,
        productId: input.productId,
        groupId: input.groupId,
        fieldKey: input.fieldKey,
      },
      field,
      input.file,
    );
  } catch {
    throw new CmsError("Product add-on upload is invalid or unavailable.", "CONFLICT");
  }
}

/** Retrieve a purchased upload for an independently authorized staff order. */
export async function readAuthorizedProductAddOnUpload(input: {
  adapter: AddOnUploadAdapter;
  orderId: string;
  lineIndex: number;
  groupId: string;
  fieldKey: string;
  authorize: (input: { transaction: StorageOps; orderId: string }) => boolean | Promise<boolean>;
}) {
  const configuration = await readAuthorizedOrderLineConfiguration({
    orderId: input.orderId,
    lineIndex: input.lineIndex,
    extensionId: "product-add-ons",
    authorize: input.authorize,
  });
  const upload = purchasedAddOnUpload(configuration, input.groupId, input.fieldKey);
  if (!upload.success) {
    throw new CmsError("Order upload not found.", "NOT_FOUND");
  }
  try {
    return await readScopedOrderUpload(
      input.adapter,
      input.orderId,
      upload.data,
      input.groupId,
      input.fieldKey,
    );
  } catch {
    throw new CmsError("Order upload not found.", "NOT_FOUND");
  }
}
