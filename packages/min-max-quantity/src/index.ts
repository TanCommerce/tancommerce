import { CmsError, defineOp, definePlugin } from "@tanstack/cms-core";
import { getAs, listAs, publicContext, systemContext } from "@tanstack/cms-core/server";
import { z } from "zod";
import type { CommerceValidationExtension } from "tancommerce";
import { evaluateQuantityRules } from "./rules.ts";
import type { QuantityRule } from "./rules.ts";
import { minMaxQuantityDefinition } from "./definition.ts";

export function minMaxQuantityCms() {
  return definePlugin({
    definition: minMaxQuantityDefinition,
    runtime: {
      ops: [
        defineOp({
          name: "tancommerceGetQuantityRule",
          method: "GET",
          access: "public",
          description: "Read the quantity constraints for a public variant.",
          input: z.strictObject({ variantId: z.string().min(1).max(200) }),
          async run(input) {
            const { variantId } = z.object({ variantId: z.string().min(1).max(200) }).parse(input);
            const context = publicContext();
            const variant = await getAs(
              systemContext("Resolve a public variant for quantity constraints", { mode: "live" }),
              {
                collection: "product_variant",
                id: variantId,
                populate: false,
              },
            );
            const productId = variant?.doc.product;
            const product =
              typeof productId === "string"
                ? await getAs(context, { collection: "product", id: productId, populate: false })
                : null;
            if (
              typeof productId !== "string" ||
              !variant?.doc.published ||
              variant.doc.isActive === false ||
              !product ||
              product.doc.productType === "external"
            ) {
              throw new CmsError("Product variant not found.", "NOT_FOUND");
            }
            const rules = await loadRules();
            const variantRule = rules.find(
              (entry) => entry.scope === "variant" && entry.id === variantId,
            );
            const productRule = rules.find(
              (entry) => entry.scope === "product" && entry.id === productId,
            );
            const rule = variantRule ?? productRule;
            return rule
              ? {
                  min: rule.min ?? null,
                  max: rule.max ?? null,
                  step: rule.step ?? null,
                  ...(productRule?.combineVariations
                    ? {
                        combineVariations: true,
                        combinedProductRule: {
                          min: productRule.min ?? null,
                          max: productRule.max ?? null,
                          step: productRule.step ?? null,
                        },
                      }
                    : null),
                }
              : null;
          },
        }),
      ],
      eventHandlers: [],
      blockTypes: [],
      fieldTypes: [],
    },
  });
}

const ruleSchema = z.object({
  scope: z.enum(["product", "variant"]),
  targetId: z.string().min(1),
  min: z.int().nonnegative().nullish(),
  max: z.int().nonnegative().nullish(),
  step: z.int().nonnegative().nullish(),
  combineVariations: z.boolean().optional(),
});

async function loadRules() {
  const rules: Array<QuantityRule> = [];
  let cursor: string | undefined;
  do {
    const page = await listAs(systemContext("read quantity rules for checkout"), {
      collection: "quantity_rule",
      cursor,
      limit: 100,
      populate: false,
    });
    for (const record of page.items) {
      const entries = z.array(z.unknown()).parse(record.doc.rules ?? []);
      for (const entry of entries) {
        const parsed = ruleSchema.safeParse(entry);
        if (
          !parsed.success ||
          (parsed.data.scope === "variant" && parsed.data.combineVariations === true) ||
          (typeof parsed.data.min === "number" &&
            typeof parsed.data.max === "number" &&
            parsed.data.min > 0 &&
            parsed.data.max > 0 &&
            parsed.data.min > parsed.data.max)
        ) {
          throw new CmsError("A quantity rule is invalid.", "INTERNAL");
        }
        const { scope, targetId, min, max, step } = parsed.data;
        if (rules.some((rule) => rule.scope === scope && rule.id === targetId)) {
          throw new CmsError("Duplicate quantity rules are configured.", "INTERNAL");
        }
        if (scope === "product" && parsed.data.combineVariations === true) {
          const product = await getAs(systemContext("validate combined variation quantity rule"), {
            collection: "product",
            id: targetId,
            populate: false,
          });
          if (product?.doc.productType !== "variable") {
            throw new CmsError(
              "Combine variations quantity rules require a variable product.",
              "INTERNAL",
            );
          }
        }
        rules.push({
          scope,
          id: targetId,
          min: min || undefined,
          max: max || undefined,
          step: step || undefined,
          ...(scope === "product" && parsed.data.combineVariations
            ? { combineVariations: true }
            : null),
        });
      }
    }
    cursor = page.nextCursor;
  } while (cursor);
  rules.sort((a, b) => `${a.scope}:${a.id}`.localeCompare(`${b.scope}:${b.id}`));
  return rules;
}

export function minMaxQuantity(): CommerceValidationExtension {
  return {
    id: "tancommerce-min-max-quantity",
    async lockForCheckout(tx) {
      if (!tx.lockCollection) {
        throw new CmsError(
          "Quantity rules require collection locking for checkout.",
          "NOT_CONFIGURED",
        );
      }
      const before = await tx.queryDocuments({ collections: ["quantity_rule"], limit: 2 });
      if (before.items.length > 1) {
        throw new CmsError("Multiple quantity rule sets are configured.", "INTERNAL");
      }
      const ids = before.items.map(({ id }) => id);
      await tx.getDocuments("quantity_rule", ids);
      await tx.lockCollection("quantity_rule");
      const after = await tx.queryDocuments({ collections: ["quantity_rule"], limit: 2 });
      if (after.items.length > 1) {
        throw new CmsError("Multiple quantity rule sets are configured.", "INTERNAL");
      }
      if (after.items.some(({ id }) => !ids.includes(id))) {
        throw new CmsError("Quantity rules changed. Review your checkout again.", "CONFLICT", {
          reason: "QUOTE_CHANGED",
        });
      }
    },
    async validate({ stage, items }) {
      const rules = await loadRules();
      const issues = evaluateQuantityRules(rules, items, stage).map((issue) => ({
        ...issue,
        message:
          issue.code === "MIN_QUANTITY"
            ? `Order at least ${issue.limit} of this item.`
            : issue.code === "MAX_QUANTITY"
              ? `Order no more than ${issue.limit} of this item.`
              : `Order this item in multiples of ${issue.limit}.`,
      }));
      return { version: JSON.stringify(rules), issues };
    },
  };
}

export { evaluateQuantityRules } from "./rules.ts";
export type { QuantityRule, QuantityIssue } from "./rules.ts";
