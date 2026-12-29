import { loadShippingZones, matchingShippingZones } from "./shipping-zones.ts";
import type { ShippingZoneDestination } from "./shipping-zones.ts";
import { pickupDetailsSchema } from "./shipping-pickup.ts";
import type { PickupDetails } from "./shipping-pickup.ts";
import { optionalWeightShippingRateSchema } from "./weight-shipping-rate.ts";
import type { WeightShippingRate } from "./weight-shipping-rate.ts";
import { CmsError } from "@tanstack/cms-core";
import { getStorage } from "@tanstack/cms-core/server";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { catalogCurrencies, shippingMethodCollection } from "./collections/index.ts";
import { freeShippingMethodRuleSchema } from "./shipping-free.ts";
import type { FreeShippingMethodRule } from "./shipping-free.ts";
import {
  flatRateShippingClassSettingsSchema,
  optionalShippingCostExpressionSchema,
  shippingClassCostSchema,
} from "./shipping-class-cost.ts";
import type { ShippingClassCost } from "./shipping-class-cost.ts";

const shippingMethodTypeSchema = z.enum(["flat", "free", "pickup", "weight"]);

export const shippingMethodDocumentSchema = z
  .object({
    name: z.string().trim().min(1).max(256),
    zone: z.string().trim().min(1),
    type: shippingMethodTypeSchema,
    taxStatus: z.enum(["taxable", "none"]).default("taxable"),
    order: z.int().nonnegative().safe().default(0),
    flatRateAmountMinor: z.int().nonnegative().safe().default(0),
    flatRateCostExpression: optionalShippingCostExpressionSchema,
    flatRateCurrency: z.enum(catalogCurrencies).optional(),
    weightRate: optionalWeightShippingRateSchema,
    pickup: pickupDetailsSchema.nullish(),
    pickupAcrossZones: z.boolean().default(false),
    pickupCostMinor: z.int().nonnegative().safe().default(0),
    pickupCurrency: z.enum(catalogCurrencies).optional(),
    flatRateNoClassAmountMinor: z.int().nonnegative().safe().default(0),
    flatRateNoClassCostExpression: optionalShippingCostExpressionSchema,
    flatRateClassCalculation: z.enum(["class", "order"]).default("class"),
    flatRateClassCosts: z.array(shippingClassCostSchema).default([]),
    freeShippingRequirement: z.unknown().optional(),
    freeShippingMinimumAmount: z.unknown().optional(),
    freeShippingCurrency: z.unknown().optional(),
    freeShippingIgnoreDiscounts: z.unknown().optional(),
    enabled: z.boolean().default(true),
  })
  .superRefine((method, context) => {
    const classSettings = flatRateShippingClassSettingsSchema.safeParse({
      flatRateAmountMinor: method.flatRateAmountMinor,
      flatRateCostExpression: method.flatRateCostExpression,
      flatRateNoClassAmountMinor: method.flatRateNoClassAmountMinor,
      flatRateNoClassCostExpression: method.flatRateNoClassCostExpression,
      flatRateClassCalculation: method.flatRateClassCalculation,
      flatRateClassCosts: method.flatRateClassCosts,
    });
    if (!classSettings.success) {
      for (const issue of classSettings.error.issues) {
        context.addIssue({ code: "custom", path: issue.path, message: issue.message });
      }
    }
    const hasConfiguredCost =
      method.flatRateAmountMinor > 0 ||
      method.flatRateCostExpression !== undefined ||
      method.flatRateNoClassAmountMinor > 0 ||
      method.flatRateNoClassCostExpression !== undefined ||
      method.flatRateClassCosts.some(
        ({ amountMinor, expression }) => (amountMinor ?? 0) > 0 || expression !== undefined,
      );
    if (method.type === "flat" && hasConfiguredCost && !method.flatRateCurrency) {
      context.addIssue({
        code: "custom",
        path: ["flatRateCurrency"],
        message: "Choose the currency for the flat rate cost.",
      });
    }
    if (method.type === "pickup" && method.pickupCostMinor > 0 && !method.pickupCurrency) {
      context.addIssue({
        code: "custom",
        path: ["pickupCurrency"],
        message: "Choose the currency for the local pickup cost.",
      });
    }
  });
const shippingMethodZoneSchema = z.object({ zone: z.string().trim().min(1) }).passthrough();

export type ShippingMethodCandidate = {
  id: string;
  name: string;
  zoneId: string;
  type: z.infer<typeof shippingMethodTypeSchema>;
  taxStatus: "taxable" | "none";
  order: number;
  flatRateAmountMinor?: number;
  flatRateCostExpression?: string;
  flatRateCurrency?: string;
  weightRate?: WeightShippingRate;
  pickupCostMinor?: number;
  pickup?: PickupDetails;
  pickupAcrossZones?: boolean;
  pickupCurrency?: string;
  flatRateNoClassAmountMinor?: number;
  flatRateNoClassCostExpression?: string;
  flatRateClassCalculation?: "class" | "order";
  flatRateClassCosts?: Array<ShippingClassCost>;
};

type CheckoutShippingMethodCandidate = ShippingMethodCandidate & {
  freeShippingRule?: FreeShippingMethodRule;
};

function invalidShippingMethodConfiguration() {
  return new CmsError("Shipping-method configuration is invalid.", "CONFLICT", {
    reason: "SHIPPING_METHOD_CONFIGURATION_INVALID",
  });
}

function unavailableShippingMethods() {
  return new CmsError("Shipping methods are unavailable.", "INTERNAL", {
    reason: "SHIPPING_METHOD_CONFIGURATION_UNAVAILABLE",
  });
}

/** Adapt one enabled saved method document to the server-side discovery contract. */
function shippingMethodCandidateFromParsedDocument(
  id: string,
  doc: z.infer<typeof shippingMethodDocumentSchema>,
): CheckoutShippingMethodCandidate {
  if (!id.trim() || !doc.enabled) {
    throw invalidShippingMethodConfiguration();
  }
  const freeRule = doc.type === "free" ? freeShippingMethodRuleSchema.safeParse(doc) : undefined;
  if (freeRule && !freeRule.success) {
    throw invalidShippingMethodConfiguration();
  }
  return {
    id,
    name: doc.name,
    zoneId: doc.zone,
    type: doc.type,
    taxStatus: doc.taxStatus,
    order: doc.order,
    ...(doc.type === "flat"
      ? {
          flatRateAmountMinor: doc.flatRateAmountMinor,
          ...(doc.flatRateCostExpression
            ? { flatRateCostExpression: doc.flatRateCostExpression }
            : null),
          ...(doc.flatRateCurrency ? { flatRateCurrency: doc.flatRateCurrency } : null),
          ...(doc.flatRateNoClassAmountMinor
            ? { flatRateNoClassAmountMinor: doc.flatRateNoClassAmountMinor }
            : null),
          ...(doc.flatRateNoClassCostExpression
            ? { flatRateNoClassCostExpression: doc.flatRateNoClassCostExpression }
            : null),
          ...(doc.flatRateClassCalculation !== "class"
            ? { flatRateClassCalculation: doc.flatRateClassCalculation }
            : null),
          ...(doc.flatRateClassCosts.length > 0
            ? { flatRateClassCosts: doc.flatRateClassCosts }
            : null),
        }
      : null),
    ...(doc.type === "weight" && doc.weightRate ? { weightRate: doc.weightRate } : null),
    ...(doc.type === "pickup" &&
    (doc.pickupCostMinor > 0 || doc.pickupCurrency || doc.pickup || doc.pickupAcrossZones)
      ? {
          pickupCostMinor: doc.pickupCostMinor,
          ...(doc.pickupAcrossZones ? { pickupAcrossZones: true } : null),
          ...(doc.pickup && Object.keys(doc.pickup).length ? { pickup: doc.pickup } : null),
          ...(doc.pickupCurrency ? { pickupCurrency: doc.pickupCurrency } : null),
        }
      : null),
    ...(doc.type === "free"
      ? {
          freeShippingRule: freeRule?.data,
        }
      : null),
  };
}

const SHIPPING_METHOD_PAGE_SIZE = 100;

/**
 * Load enabled saved methods for a host-resolved zone through server-side CMS storage.
 * Editorial publication state does not control private operational settings.
 */
async function loadShippingMethodsWithRules(
  zoneId: string,
  storage?: Pick<StorageOps, "queryDocuments">,
): Promise<Array<CheckoutShippingMethodCandidate>> {
  if (typeof zoneId !== "string" || !zoneId.trim()) {
    throw new CmsError("Shipping zone ID is invalid.", "CONFLICT", {
      reason: "SHIPPING_ZONE_ID_INVALID",
    });
  }
  const selectedZoneId = zoneId.trim();

  let source: Pick<StorageOps, "queryDocuments">;
  try {
    source = storage ?? (await getStorage());
  } catch {
    throw unavailableShippingMethods();
  }

  const methods: Array<CheckoutShippingMethodCandidate> = [];
  let offset = 0;
  while (true) {
    let page: Awaited<ReturnType<StorageOps["queryDocuments"]>>;
    try {
      page = await source.queryDocuments({
        collections: [shippingMethodCollection.name],
        publishedOnly: false,
        sort: { field: "id", dir: "asc" },
        limit: SHIPPING_METHOD_PAGE_SIZE,
        offset,
      });
    } catch {
      throw unavailableShippingMethods();
    }

    for (const row of page.items) {
      if (row.deletedAt) {
        continue;
      }
      const zone = shippingMethodZoneSchema.safeParse(row.doc);
      if (!zone.success || zone.data.zone !== selectedZoneId) {
        continue;
      }
      const doc = shippingMethodDocumentSchema.safeParse(row.doc);
      if (!doc.success) {
        throw invalidShippingMethodConfiguration();
      }
      if (!doc.data.enabled) {
        continue;
      }
      methods.push(shippingMethodCandidateFromParsedDocument(row.id, doc.data));
    }

    offset += page.items.length;
    if (page.items.length === 0 || offset >= page.total) {
      break;
    }
  }

  return methods.toSorted((left, right) => {
    if (left.order !== right.order) {
      return left.order - right.order;
    }
    return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
  });
}

/** Load enabled shipping methods with private rules for server-side checkout pricing. */
export function loadCheckoutShippingMethodsForZone(
  zoneId: string,
  storage?: Pick<StorageOps, "queryDocuments">,
) {
  return loadShippingMethodsWithRules(zoneId, storage);
}

/** Adapt private checkout rules to the public server-side method discovery contract. */
export async function loadShippingMethodsForZone(
  zoneId: string,
  storage?: Pick<StorageOps, "queryDocuments">,
): Promise<Array<ShippingMethodCandidate>> {
  const methods = await loadShippingMethodsWithRules(zoneId, storage);
  return methods.map(({ freeShippingRule: _freeShippingRule, ...method }) => method);
}

/** Primary-zone methods plus merchant-opted-in local pickup from broader matching zones. */
export async function loadShippingMethodsForDestination(
  destination: ShippingZoneDestination,
  storage?: Pick<StorageOps, "queryDocuments">,
) {
  const zones = matchingShippingZones({ zones: await loadShippingZones(storage), destination });
  const [first, ...broader] = zones;
  if (!first) {
    return [];
  }
  const primary = await loadShippingMethodsWithRules(first.id, storage);
  const alternatives = await Promise.all(
    broader.map(({ id }) => loadShippingMethodsWithRules(id, storage)),
  );
  return [
    ...primary,
    ...alternatives.flat().filter((method) => method.type === "pickup" && method.pickupAcrossZones),
  ];
}
