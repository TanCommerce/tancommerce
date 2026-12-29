import { createHash } from "node:crypto";
import { CmsError } from "@tanstack/cms-core";
import { listAs, systemContext } from "@tanstack/cms-core/server";
import { z } from "zod";
import type { CommerceCartBundleExtension } from "tancommerce";
import { loadProductBundle, quoteProductBundle } from "./index.ts";
import { productBundleSelectionSchema } from "./rules.ts";
import { productBundleCollection } from "./definition.ts";

const id = z.string().min(1).max(200);
const configurationSchema = z.strictObject({
  productId: id,
  quantity: z.int().min(1).max(1000),
  selection: productBundleSelectionSchema,
  key: z.string().min(1).max(80),
});

function groupIdentity(configuration: z.infer<typeof configurationSchema>) {
  const selection = [...configuration.selection].sort((a, b) => a.key.localeCompare(b.key));
  return JSON.stringify([configuration.productId, configuration.quantity, selection]);
}

function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

async function parentVariant(productId: string) {
  const context = systemContext("Resolve a published bundle parent variant", { mode: "live" });
  let cursor: string | undefined;
  const seen = new Set<string>();
  const ids: Array<string> = [];
  do {
    const page = await listAs(context, {
      collection: "product_variant",
      where: { product: productId },
      cursor,
      limit: 100,
      populate: false,
    });
    for (const row of page.items) {
      if (row.doc.published === true && row.doc.isActive !== false) {
        ids.push(row.id);
      }
    }
    cursor = page.nextCursor ?? undefined;
    if (cursor && seen.has(cursor)) {
      throw new CmsError("Bundle variants are ambiguous.", "CONFLICT");
    }
    if (cursor) {
      seen.add(cursor);
    }
  } while (cursor);
  if (ids.length !== 1) {
    throw new CmsError("A bundle requires exactly one active parent variant.", "CONFLICT");
  }
  return ids[0];
}

async function checkoutQuote(productId: string, selection: unknown, quantity: number) {
  const definition = await loadProductBundle(productId);
  const quote = await quoteProductBundle(productId, selection, quantity);
  // The cart currently identifies lines by variant ID. Do not silently merge
  // different components or expose hidden component IDs in shopper responses.
  if (
    new Set(quote.components.map((line) => line.variantId)).size !== quote.components.length ||
    !quote.components.length ||
    quote.components.length > 99
  ) {
    throw new CmsError("This bundle requires unsupported cart grouping.", "CONFLICT", {
      reason: "BUNDLE_GROUPING_UNSUPPORTED",
    });
  }
  const parent = await parentVariant(productId);
  return { definition, quote, parent };
}

/** Opt in to bundle cart operations, repricing and checkout validation together. */
export function productBundlesCheckout(): CommerceCartBundleExtension {
  const extensionId = "product-bundles";
  return {
    id: extensionId,
    groupKey(value) {
      return groupIdentity(configurationSchema.parse(value));
    },
    async resolve({ productId, quantity, selection }) {
      const parsed = productBundleSelectionSchema.safeParse(selection);
      if (!parsed.success) {
        throw new CmsError("Bundle selections are invalid.", "CONFLICT");
      }
      const { quote, parent } = await checkoutQuote(productId, parsed.data, quantity);
      return [
        {
          variantId: parent,
          quantity,
          configuration: {
            [extensionId]: z
              .json()
              .parse({ productId, quantity, selection: parsed.data, key: "$parent" }),
          },
        },
        ...quote.components.map(({ key, variantId, quantity: units }) => ({
          variantId,
          quantity: units,
          configuration: {
            [extensionId]: z.json().parse({ productId, quantity, selection: parsed.data, key }),
          },
        })),
      ];
    },
    pricing: {
      id: extensionId,
      allowBundleParent: true,
      async resolve({ item, configuration }) {
        if (configuration === undefined) {
          return { adjustment: 0, version: "none" };
        }
        const parsed = configurationSchema.safeParse(configuration);
        if (!parsed.success) {
          throw new CmsError("Bundle configuration is invalid.", "CONFLICT");
        }
        const { definition, quote, parent } = await checkoutQuote(
          parsed.data.productId,
          parsed.data.selection,
          parsed.data.quantity,
        );
        const line =
          parsed.data.key === "$parent"
            ? {
                key: "$parent",
                variantId: parent,
                quantity: parsed.data.quantity,
                amount: Number(BigInt(definition.baseAmount) * BigInt(parsed.data.quantity)),
              }
            : quote.components.find(({ key }) => key === parsed.data.key);
        if (
          !line ||
          line.variantId !== item.variantId ||
          (parsed.data.key === "$parent" && item.productId !== parsed.data.productId) ||
          line.quantity !== item.quantity ||
          quote.currency !== item.currency
        ) {
          throw new CmsError("Bundle component changed. Review the complete bundle.", "CONFLICT");
        }
        const adjustment = BigInt(line.amount) - BigInt(item.unitAmount) * BigInt(item.quantity);
        if (
          adjustment < BigInt(Number.MIN_SAFE_INTEGER) ||
          adjustment > BigInt(Number.MAX_SAFE_INTEGER)
        ) {
          throw new CmsError("Bundle price is invalid.", "CONFLICT");
        }
        return {
          adjustment: Number(adjustment),
          configuration: z.json().parse(parsed.data),
          version: digest([definition, parsed.data, line]),
          ...(parsed.data.key !== "$parent" &&
          !quote.visibleComponents.some(({ key }) => key === parsed.data.key)
            ? { shopperHidden: true as const }
            : null),
        };
      },
    },
    validation: {
      id: extensionId,
      async lockForCheckout(transaction) {
        if (!transaction.lockCollection) {
          throw new CmsError("Bundle checkout requires storage locks.", "NOT_CONFIGURED");
        }
        await transaction.lockCollection(productBundleCollection.name);
      },
      async validate({ items }) {
        const groups = new Map<string, Array<{ item: (typeof items)[number]; key: string }>>();
        for (const item of items) {
          const value = item.configuration?.[extensionId];
          if (value === undefined) {
            continue;
          }
          const parsed = configurationSchema.safeParse(value);
          if (!parsed.success) {
            return {
              version: "invalid",
              issues: [{ code: "BUNDLE_INVALID", message: "Bundle configuration is invalid." }],
            };
          }
          const group = groupIdentity(parsed.data);
          groups.set(group, [...(groups.get(group) ?? []), { item, key: parsed.data.key }]);
        }
        const versions: Array<unknown> = [];
        for (const [identity, lines] of groups) {
          const value = lines[0]?.item.configuration?.[extensionId];
          const config = configurationSchema.parse(value);
          const { definition, quote, parent } = await checkoutQuote(
            config.productId,
            config.selection,
            config.quantity,
          );
          if (
            lines.length !== quote.components.length + 1 ||
            new Set(lines.map(({ key }) => key)).size !== lines.length ||
            !lines.some(
              ({ item, key }) =>
                key === "$parent" && item.variantId === parent && item.quantity === config.quantity,
            ) ||
            quote.components.some(
              (expected) =>
                !lines.some(
                  ({ item, key }) =>
                    key === expected.key &&
                    item.variantId === expected.variantId &&
                    item.quantity === expected.quantity,
                ),
            )
          ) {
            return {
              version: "invalid",
              issues: [
                { code: "BUNDLE_INCOMPLETE", message: "Review or remove the complete bundle." },
              ],
            };
          }
          versions.push([identity, definition, quote.components]);
        }
        return { version: digest(versions), issues: [] };
      },
    },
  };
}
