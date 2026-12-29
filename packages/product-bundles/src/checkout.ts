import { createHash } from "node:crypto";
import { CmsError } from "@tanstack/cms-core";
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

async function checkoutQuote(productId: string, selection: unknown, quantity: number) {
  const definition = await loadProductBundle(productId);
  const quote = await quoteProductBundle(productId, selection, quantity);
  // The current cart identifies lines by real variant ID. Refuse configurations
  // it cannot represent without losing parent prices, hidden lines or identity.
  if (
    definition.baseAmount !== 0 ||
    quote.components.length !== quote.visibleComponents.length ||
    new Set(quote.components.map((line) => line.variantId)).size !== quote.components.length ||
    !quote.components.length
  ) {
    throw new CmsError("This bundle requires unsupported cart grouping.", "CONFLICT", {
      reason: "BUNDLE_GROUPING_UNSUPPORTED",
    });
  }
  return { definition, quote };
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
      const { quote } = await checkoutQuote(productId, parsed.data, quantity);
      return quote.components.map(({ key, variantId, quantity: units }) => ({
        variantId,
        quantity: units,
        configuration: {
          [extensionId]: z.json().parse({ productId, quantity, selection: parsed.data, key }),
        },
      }));
    },
    pricing: {
      id: extensionId,
      async resolve({ item, configuration }) {
        if (configuration === undefined) {
          return { adjustment: 0, version: "none" };
        }
        const parsed = configurationSchema.safeParse(configuration);
        if (!parsed.success) {
          throw new CmsError("Bundle configuration is invalid.", "CONFLICT");
        }
        const { definition, quote } = await checkoutQuote(
          parsed.data.productId,
          parsed.data.selection,
          parsed.data.quantity,
        );
        const line = quote.components.find(({ key }) => key === parsed.data.key);
        if (
          !line ||
          line.variantId !== item.variantId ||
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
          const { definition, quote } = await checkoutQuote(
            config.productId,
            config.selection,
            config.quantity,
          );
          if (
            lines.length !== quote.components.length ||
            new Set(lines.map(({ key }) => key)).size !== lines.length ||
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
