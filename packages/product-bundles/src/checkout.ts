import { createHash } from "node:crypto";
import { CmsError } from "@tanstack/cms-core";
import { listAs, systemContext } from "@tanstack/cms-core/server";
import { z } from "zod";
import { loadCatalogSelection } from "tancommerce";
import type { CommerceCartBundleExtension } from "tancommerce";
import { loadProductBundle, quoteProductBundle } from "./index.ts";
import { productBundleSelectionSchema } from "./rules.ts";
import { bundleLineConfigurationSchema as configurationSchema } from "./order-description.ts";
import { productBundleCollection } from "./definition.ts";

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

/** Cart and stock accounting use one line per variant, even when several
 * bundle components select that variant. Mixed visibility requires separate lines. */
function groupComponents(quote: Awaited<ReturnType<typeof quoteProductBundle>>) {
  const visible = new Set(quote.visibleComponents.map(({ key }) => key));
  const groups = new Map<
    string,
    {
      key: string;
      variantId: string;
      quantity: number;
      attributeTermIds?: Array<string>;
      amount: number;
      visible: boolean;
    }
  >();
  for (const line of quote.components) {
    const previous = groups.get(line.variantId);
    const isVisible = visible.has(line.key);
    if (!previous) {
      groups.set(line.variantId, { ...line, visible: isVisible });
      continue;
    }
    if (previous.visible !== isVisible) {
      throw new CmsError("A variant cannot be both visible and hidden in one bundle.", "CONFLICT", {
        reason: "BUNDLE_MIXED_VISIBILITY",
      });
    }
    const quantity = previous.quantity + line.quantity;
    const amount = previous.amount + line.amount;
    if (!Number.isSafeInteger(quantity) || !Number.isSafeInteger(amount)) {
      throw new CmsError("Bundle component totals are too large.", "CONFLICT");
    }
    groups.set(line.variantId, {
      key: previous.key,
      variantId: line.variantId,
      ...(line.attributeTermIds ? { attributeTermIds: line.attributeTermIds } : null),
      quantity,
      amount,
      visible: previous.visible || isVisible,
    });
  }
  return [...groups.values()];
}

async function checkoutQuote(productId: string, selection: unknown, quantity: number) {
  const definition = await loadProductBundle(productId);
  const quote = await quoteProductBundle(productId, selection, quantity);
  const components = groupComponents(quote);
  if (!components.length || components.length > 99) {
    throw new CmsError("This bundle requires unsupported cart grouping.", "CONFLICT", {
      reason: "BUNDLE_GROUPING_UNSUPPORTED",
    });
  }
  if (definition.shipping?.mode === "assembled") {
    const individual = new Map(
      definition.components.map((component) => [
        component.key,
        component.shippedIndividually === true,
      ]),
    );
    const byVariant = new Map<string, boolean>();
    for (const component of quote.components) {
      const shipped = individual.get(component.key) === true;
      if (byVariant.has(component.variantId) && byVariant.get(component.variantId) !== shipped) {
        throw new CmsError("A variant has conflicting shipping modes.", "CONFLICT");
      }
      byVariant.set(component.variantId, shipped);
    }
  }
  const parent = await parentVariant(productId);
  return { definition, quote, components, parent };
}

/** Opt in to bundle cart operations, repricing and checkout validation together. */
export function productBundlesCheckout(): CommerceCartBundleExtension {
  const extensionId = "product-bundles";
  return {
    id: extensionId,
    groupKey(value) {
      return groupIdentity(configurationSchema.parse(value));
    },
    async canEdit(value) {
      const config = configurationSchema.parse(value);
      return (await loadProductBundle(config.productId)).cartEditing;
    },
    resize(value, quantity) {
      const config = configurationSchema.parse(value);
      return { productId: config.productId, quantity, selection: z.json().parse(config.selection) };
    },
    async resolve({ productId, quantity, selection }) {
      const parsed = productBundleSelectionSchema.safeParse(selection);
      if (!parsed.success) {
        throw new CmsError("Bundle selections are invalid.", "CONFLICT");
      }
      const { definition, components, parent } = await checkoutQuote(
        productId,
        parsed.data,
        quantity,
      );
      const editing = definition.cartEditing ? { editable: true } : {};
      return [
        {
          variantId: parent,
          quantity,
          configuration: {
            [extensionId]: z
              .json()
              .parse({ productId, quantity, selection: parsed.data, key: "$parent", ...editing }),
          },
        },
        ...components.map(({ key, variantId, quantity: units, attributeTermIds }) => ({
          variantId,
          quantity: units,
          ...(attributeTermIds ? { attributeTermIds } : null),
          configuration: {
            [extensionId]: z
              .json()
              .parse({ productId, quantity, selection: parsed.data, key, ...editing }),
          },
        })),
      ];
    },
    pricing: {
      id: extensionId,
      allowBundleParent: true,
      async projectShipping({ item, configuration, transaction, bundleContainer }) {
        const parsed = configurationSchema.safeParse(configuration);
        if (!parsed.success) {
          throw new CmsError("Bundle configuration is invalid.", "CONFLICT");
        }
        const { definition, components, parent } = await checkoutQuote(
          parsed.data.productId,
          parsed.data.selection,
          parsed.data.quantity,
        );
        const shipping = definition.shipping;
        if (!shipping) {
          return undefined;
        }
        if (parsed.data.key !== "$parent") {
          const group = components.find(({ key }) => key === parsed.data.key);
          if (!group || group.variantId !== item.variantId) {
            throw new CmsError("Bundle shipping changed.", "CONFLICT");
          }
          const component = definition.components.find(({ key }) => key === group.key);
          return {
            requiresShipping:
              item.requiresShipping === true &&
              (shipping.mode === "unassembled" || component?.shippedIndividually === true),
          };
        }
        if (item.variantId !== parent) {
          throw new CmsError("Bundle shipping changed.", "CONFLICT");
        }
        if (shipping.mode === "unassembled") {
          return { requiresShipping: false };
        }
        if (!bundleContainer) {
          throw new CmsError("Bundle container is unavailable.", "CONFLICT");
        }
        const valueVariantIds = [parent];
        let weight = bundleContainer.weight;
        for (const component of components) {
          const settings = definition.components.find(({ key }) => key === component.key);
          if (settings?.shippedIndividually) {
            continue;
          }
          const catalog = await loadCatalogSelection(component.variantId, component.quantity, {
            attributeTermIds: component.attributeTermIds,
            transaction,
            requestedCurrency: definition.currency,
          });
          if (!catalog.requiresShipping) {
            continue;
          }
          if (!bundleContainer.requiresShipping) {
            throw new CmsError("An assembled bundle requires a physical container.", "CONFLICT");
          }
          valueVariantIds.push(component.variantId);
          if (shipping.weight === "preserve") {
            weight += ((catalog.weight ?? 0) * component.quantity) / parsed.data.quantity;
          }
        }
        return {
          requiresShipping: bundleContainer.requiresShipping,
          ...(bundleContainer.requiresShipping
            ? {
                weight,
                ...(bundleContainer.shippingClassId
                  ? { shippingClassId: bundleContainer.shippingClassId }
                  : null),
                ...(bundleContainer.dimensions ? { dimensions: bundleContainer.dimensions } : null),
                valueVariantIds,
              }
            : null),
        };
      },
      async resolve({ item, configuration }) {
        if (configuration === undefined) {
          return { adjustment: 0, version: "none" };
        }
        const parsed = configurationSchema.safeParse(configuration);
        if (!parsed.success) {
          throw new CmsError("Bundle configuration is invalid.", "CONFLICT");
        }
        const { definition, quote, components, parent } = await checkoutQuote(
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
            : components.find(({ key }) => key === parsed.data.key);
        if (
          !line ||
          line.variantId !== item.variantId ||
          (parsed.data.key === "$parent" && item.productId !== parsed.data.productId) ||
          JSON.stringify(("attributeTermIds" in line ? line.attributeTermIds : undefined) ?? []) !==
            JSON.stringify(item.attributeTermIds ?? []) ||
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
          !components.find(({ key }) => key === parsed.data.key)?.visible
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
          const { definition, quote, components, parent } = await checkoutQuote(
            config.productId,
            config.selection,
            config.quantity,
          );
          if (
            lines.length !== components.length + 1 ||
            new Set(lines.map(({ key }) => key)).size !== lines.length ||
            !lines.some(
              ({ item, key }) =>
                key === "$parent" && item.variantId === parent && item.quantity === config.quantity,
            ) ||
            components.some(
              (expected) =>
                !lines.some(
                  ({ item, key }) =>
                    key === expected.key &&
                    item.variantId === expected.variantId &&
                    JSON.stringify(item.attributeTermIds ?? []) ===
                      JSON.stringify(expected.attributeTermIds ?? []) &&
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
