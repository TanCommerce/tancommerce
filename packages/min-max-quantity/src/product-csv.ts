import { CmsError } from "@tanstack/cms-core";
import type { Doc, JsonValue } from "@tanstack/cms-core";
import { assertCollectionAccess, commitDocument } from "@tanstack/cms-core/server";
import type { IndexedDocumentRecord, StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import type { CommerceProductCsvExtension } from "tancommerce";
import { quantityRuleCollection } from "./definition.ts";

export const MIN_MAX_PRODUCT_CSV_COLUMNS = [
  "Meta: minimum_allowed_quantity",
  "Meta: maximum_allowed_quantity",
  "Meta: group_of_quantity",
  "Meta: minmax_cart_exclude",
  "Meta: minmax_category_group_of_exclude",
] as const;

const ruleEntrySchema = z
  .object({
    scope: z.enum(["product", "variant", "category"]),
    targetId: z.string().min(1),
    min: z.int().nonnegative().nullish(),
    max: z.int().nonnegative().nullish(),
    step: z.int().nonnegative().nullish(),
    combineVariations: z.boolean().nullish(),
    excludeFromOrderRules: z.boolean().nullish(),
    excludeFromCategoryRules: z.boolean().nullish(),
    excludeFromCategoryGroupRules: z.boolean().nullish(),
  })
  .passthrough();

type RuleEntry = z.infer<typeof ruleEntrySchema>;
type RuleSet = {
  record?: IndexedDocumentRecord;
  entries: Array<Doc>;
  parsedProductRules: Array<{ raw: Doc; parsed: RuleEntry }>;
  parsedVariantRules: Array<{ raw: Doc; parsed: RuleEntry }>;
};
type Changes = {
  min: { present: boolean; value?: number };
  max: { present: boolean; value?: number };
  step: { present: boolean; value?: number };
  excludeFromOrderRules: { present: boolean; value?: boolean };
  excludeFromCategoryGroupRules: { present: boolean; value?: boolean };
  issues: Array<{ field: string; message: string }>;
};

function isJsonValue(value: unknown): value is JsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return true;
  }
  if (typeof value === "number") {
    return Number.isFinite(value);
  }
  if (Array.isArray(value)) {
    return value.every(isJsonValue);
  }
  return typeof value === "object" && Object.values(value).every(isJsonValue);
}

function isDoc(value: unknown): value is Doc {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every(isJsonValue)
  );
}

function currentRuleSet(storage: StorageOps): Promise<RuleSet> {
  return storage
    .queryDocuments({
      collections: [quantityRuleCollection.name],
      publishedOnly: false,
      sort: { field: "id", dir: "asc" },
      limit: 2,
    })
    .then((page) => {
      if (page.items.length > 1) {
        throw new CmsError("Multiple quantity rule sets are configured.", "INTERNAL");
      }
      const record = page.items[0];
      const document = record?.doc;
      const parsedDocument = z
        .object({ rules: z.array(z.unknown()).default([]) })
        .passthrough()
        .safeParse(document ?? { rules: [] });
      if (!parsedDocument.success) {
        throw new CmsError("The quantity rule set cannot be read safely.", "INTERNAL");
      }
      const entries: Array<Doc> = [];
      const parsedProductRules: RuleSet["parsedProductRules"] = [];
      const parsedVariantRules: RuleSet["parsedVariantRules"] = [];
      for (const candidate of parsedDocument.data.rules) {
        const parsed = ruleEntrySchema.safeParse(candidate);
        if (!parsed.success || !isDoc(candidate)) {
          throw new CmsError(
            "A quantity rule is invalid and cannot be exported safely.",
            "INTERNAL",
          );
        }
        const raw = candidate;
        entries.push(raw);
        if (parsed.data.scope === "product") {
          parsedProductRules.push({ raw, parsed: parsed.data });
        } else if (parsed.data.scope === "variant") {
          parsedVariantRules.push({ raw, parsed: parsed.data });
        }
      }
      return { ...(record ? { record } : null), entries, parsedProductRules, parsedVariantRules };
    });
}

function ruleForTarget(
  ruleSet: RuleSet,
  productId: string,
  scope: "product" | "variant" = "product",
) {
  const entries = scope === "variant" ? ruleSet.parsedVariantRules : ruleSet.parsedProductRules;
  const matches = entries.filter(({ parsed }) => parsed.targetId === productId);
  if (matches.length > 1) {
    throw new CmsError("Duplicate product quantity rules are configured.", "INTERNAL");
  }
  return matches[0]?.parsed;
}

function parseWholeNumber(fields: Readonly<Record<string, string>>, column: string) {
  if (!Object.hasOwn(fields, column)) {
    return { present: false } as const;
  }
  const raw = fields[column]?.trim() ?? "";
  if (raw === "") {
    return { present: true } as const;
  }
  if (!/^\d+$/.test(raw)) {
    return {
      present: true,
      issue: {
        field: column,
        message: "Enter a non-negative whole number or leave the product rule blank.",
      },
    } as const;
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) {
    return {
      present: true,
      issue: { field: column, message: "The whole number exceeds the supported safe range." },
    } as const;
  }
  return { present: true, value: value > 0 ? value : undefined } as const;
}

function parseYesNo(fields: Readonly<Record<string, string>>, column: string) {
  if (!Object.hasOwn(fields, column)) {
    return { present: false } as const;
  }
  const value = fields[column]?.trim().toLowerCase() ?? "";
  if (value === "" || value === "no") {
    return { present: true, value: false } as const;
  }
  if (value === "yes") {
    return { present: true, value: true } as const;
  }
  return {
    present: true,
    issue: { field: column, message: "Enter `yes` or `no` for this quantity-rule field." },
  } as const;
}

function parseChanges(fields: Readonly<Record<string, string>>): Changes {
  const min = parseWholeNumber(fields, MIN_MAX_PRODUCT_CSV_COLUMNS[0]);
  const max = parseWholeNumber(fields, MIN_MAX_PRODUCT_CSV_COLUMNS[1]);
  const step = parseWholeNumber(fields, MIN_MAX_PRODUCT_CSV_COLUMNS[2]);
  const excludeFromOrderRules = parseYesNo(fields, MIN_MAX_PRODUCT_CSV_COLUMNS[3]);
  const excludeFromCategoryGroupRules = parseYesNo(fields, MIN_MAX_PRODUCT_CSV_COLUMNS[4]);
  return {
    min,
    max,
    step,
    excludeFromOrderRules,
    excludeFromCategoryGroupRules,
    issues: [min, max, step, excludeFromOrderRules, excludeFromCategoryGroupRules].flatMap(
      (change) => ("issue" in change && change.issue ? [change.issue] : []),
    ),
  };
}

function changedValue<T>(change: { present: boolean; value?: T }, current: T | undefined) {
  return change.present ? change.value : current;
}

function normalizedLimit(value: number | null | undefined) {
  return typeof value === "number" && value > 0 ? value : undefined;
}

function mergedLimits(changes: Changes, current?: RuleEntry) {
  return {
    min: changedValue(changes.min, normalizedLimit(current?.min)),
    max: changedValue(changes.max, normalizedLimit(current?.max)),
    step: changedValue(changes.step, normalizedLimit(current?.step)),
  };
}

function validateBounds(changes: Changes, current?: RuleEntry) {
  if (changes.issues.length > 0) {
    return changes.issues;
  }
  const { min, max } = mergedLimits(changes, current);
  return min !== undefined && max !== undefined && min > max
    ? [
        {
          field: MIN_MAX_PRODUCT_CSV_COLUMNS[0],
          message: "The minimum quantity cannot exceed the maximum quantity.",
        },
      ]
    : [];
}

function recordRevision(record?: IndexedDocumentRecord) {
  const revision = record?.doc._revision;
  return typeof revision === "number" && Number.isSafeInteger(revision) && revision > 0
    ? revision
    : 0;
}

export function minMaxProductCsvExtension(): CommerceProductCsvExtension {
  return {
    columns: MIN_MAX_PRODUCT_CSV_COLUMNS,
    authorize({ context, action }) {
      assertCollectionAccess(context.session, quantityRuleCollection.name, "read");
      if (action === "import") {
        assertCollectionAccess(context.session, quantityRuleCollection.name, "create");
        assertCollectionAccess(context.session, quantityRuleCollection.name, "update");
        assertCollectionAccess(context.session, quantityRuleCollection.name, "publish");
      }
    },
    async exportFields({ productIds, variantIds = [], storage }) {
      const ruleSet = await currentRuleSet(storage);
      const fieldsByProductId: Record<string, Readonly<Record<string, string>>> = {};
      const fieldsByVariantId: Record<string, Readonly<Record<string, string>>> = {};
      const omissions: Array<{ productId: string; field: string; reason: string }> = [];
      for (const [scope, ids, output] of [
        ["product", productIds, fieldsByProductId],
        ["variant", variantIds, fieldsByVariantId],
      ] as const) {
        for (const targetId of ids) {
          const rule = ruleForTarget(ruleSet, targetId, scope);
          if (!rule) {
            continue;
          }
          output[targetId] = {
            [MIN_MAX_PRODUCT_CSV_COLUMNS[0]]: String(normalizedLimit(rule.min) ?? ""),
            [MIN_MAX_PRODUCT_CSV_COLUMNS[1]]: String(normalizedLimit(rule.max) ?? ""),
            [MIN_MAX_PRODUCT_CSV_COLUMNS[2]]: String(normalizedLimit(rule.step) ?? ""),
            [MIN_MAX_PRODUCT_CSV_COLUMNS[3]]: rule.excludeFromOrderRules ? "yes" : "no",
            [MIN_MAX_PRODUCT_CSV_COLUMNS[4]]: rule.excludeFromCategoryGroupRules ? "yes" : "no",
          };
          for (const [enabled, field] of [
            [rule.combineVariations, "Combine variations"],
            [rule.excludeFromCategoryRules, "Exclude from all category rules"],
          ] as const) {
            if (enabled) {
              omissions.push({
                productId: targetId,
                field,
                reason:
                  "This setting is not represented by the five documented product CSV metadata columns.",
              });
            }
          }
        }
      }
      return { fieldsByProductId, fieldsByVariantId, omissions };
    },
    async validateImportRows({ rows, storage }) {
      const productIds = [
        ...new Set(rows.flatMap((row) => (row.productId ? [row.productId] : []))),
      ];
      const ruleSet = productIds.length > 0 ? await currentRuleSet(storage) : undefined;
      return rows.flatMap(({ row, productId, scope, fields }) => {
        const changes = parseChanges(fields);
        const current = productId && ruleSet ? ruleForTarget(ruleSet, productId, scope) : undefined;
        return validateBounds(changes, current).map((entry) => ({ row, ...entry }));
      });
    },
    async prepareImport({ transaction }) {
      if (!transaction.lockCollection) {
        throw new CmsError(
          "Min/Max product CSV import requires quantity-rule collection locking.",
          "NOT_CONFIGURED",
        );
      }
      await transaction.lockCollection(quantityRuleCollection.name);
      await currentRuleSet(transaction);
    },
    async importFields({ productId, scope = "product", fields, transaction, context }) {
      const changes = parseChanges(fields);
      const ruleSet = await currentRuleSet(transaction);
      const current = ruleForTarget(ruleSet, productId, scope);
      const issues = validateBounds(changes, current);
      if (issues.length > 0) {
        throw new CmsError("The Min/Max product CSV row is invalid.", "BAD_REQUEST", { issues });
      }
      const limits = mergedLimits(changes, current);
      const excludeFromOrderRules = changedValue(
        changes.excludeFromOrderRules,
        current?.excludeFromOrderRules ?? false,
      );
      const excludeFromCategoryGroupRules = changedValue(
        changes.excludeFromCategoryGroupRules,
        current?.excludeFromCategoryGroupRules ?? false,
      );
      const nextRule = {
        scope,
        targetId: productId,
        ...(limits.min !== undefined ? { min: limits.min } : null),
        ...(limits.max !== undefined ? { max: limits.max } : null),
        ...(limits.step !== undefined ? { step: limits.step } : null),
        ...(current?.combineVariations ? { combineVariations: true } : null),
        ...(excludeFromOrderRules ? { excludeFromOrderRules: true } : null),
        ...(current?.excludeFromCategoryRules ? { excludeFromCategoryRules: true } : null),
        ...(excludeFromCategoryGroupRules ? { excludeFromCategoryGroupRules: true } : null),
      };
      const hasRule =
        limits.min !== undefined ||
        limits.max !== undefined ||
        limits.step !== undefined ||
        nextRule.combineVariations === true ||
        nextRule.excludeFromOrderRules === true ||
        nextRule.excludeFromCategoryRules === true ||
        nextRule.excludeFromCategoryGroupRules === true;
      const existing = ruleSet.entries.find(
        (entry) => entry.scope === scope && entry.targetId === productId,
      );
      const sameRule =
        current !== undefined &&
        normalizedLimit(current.min) === limits.min &&
        normalizedLimit(current.max) === limits.max &&
        normalizedLimit(current.step) === limits.step &&
        Boolean(current.combineVariations) === Boolean(nextRule.combineVariations) &&
        Boolean(current.excludeFromOrderRules) === excludeFromOrderRules &&
        Boolean(current.excludeFromCategoryRules) === Boolean(nextRule.excludeFromCategoryRules) &&
        Boolean(current.excludeFromCategoryGroupRules) === excludeFromCategoryGroupRules;
      if ((!hasRule && !existing) || (hasRule && sameRule)) {
        return;
      }
      const rules = ruleSet.entries.filter(
        (entry) => !(entry.scope === scope && entry.targetId === productId),
      );
      if (hasRule) {
        rules.push(nextRule);
      }
      const record = ruleSet.record;
      const document = record
        ? { ...record.doc, rules }
        : { title: "Imported quantity rules", rules, published: false };
      const actor = context.session.user?.id;
      if (!actor) {
        throw new CmsError(
          "Min/Max product CSV import requires an authenticated staff actor.",
          "FORBIDDEN",
        );
      }
      await commitDocument(quantityRuleCollection.name, record?.id ?? "quantity-rules", document, {
        actor,
        session: context.session,
        ctx: context.access,
        expectedRevision: recordRevision(record),
        expectedPendingVersion: 0,
        summary: `Imported Min/Max product rules from product CSV for ${productId}.`,
      });
    },
  };
}
