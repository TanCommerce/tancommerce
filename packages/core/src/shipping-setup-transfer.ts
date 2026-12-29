import { isSupportedShippingCostExpression } from "./shipping-cost-expression.ts";
import { shippingClassCostSchema } from "./shipping-class-cost.ts";
import { createHash } from "node:crypto";
import { CmsError } from "@tanstack/cms-core";
import { commitDocument, systemContext } from "@tanstack/cms-core/server";
import type { CmsOpContext } from "@tanstack/cms-core";
import type { StorageAdapter } from "@tanstack/cms-core/server";
import { z } from "zod";
import {
  catalogCurrencies,
  shippingClassCollection,
  shippingMethodCollection,
  shippingZoneCollection,
} from "./collections/index.ts";
import { flatRateShippingClassSettingsSchema } from "./shipping-class-cost.ts";
import { freeShippingMethodRuleSchema } from "./shipping-free.ts";
import { shippingMethodDocumentSchema } from "./shipping-methods.ts";
import { pickupDetailsSchema } from "./shipping-pickup.ts";
import { shippingZoneConfigurationSchema } from "./shipping-zone-schema.ts";
import { shippingZoneCandidateFromDocument } from "./shipping-zones.ts";
import { weightShippingRateSchema } from "./weight-shipping-rate.ts";

const sourceId = z
  .string()
  .min(1)
  .max(200)
  .refine((value) => value.trim() === value);
const common = {
  name: z.string().trim().min(1).max(256),
  taxStatus: z.enum(["taxable", "none"]).default("taxable"),
  order: z.int().nonnegative().safe().default(0),
  enabled: z.boolean().default(true),
};
const configSchemas = {
  flat: z.strictObject({
    ...common,
    type: z.literal("flat"),
    ...flatRateShippingClassSettingsSchema.shape,
    flatRateClassCosts: z.array(shippingClassCostSchema).max(2000).default([]),
    flatRateCurrency: z.enum(catalogCurrencies).optional(),
  }),
  free: z.strictObject({
    ...common,
    ...freeShippingMethodRuleSchema.shape,
    freeShippingCurrency: z.enum(catalogCurrencies).optional(),
  }),
  pickup: z.strictObject({
    ...common,
    type: z.literal("pickup"),
    pickupAcrossZones: z.boolean().default(false),
    pickup: z.strictObject(pickupDetailsSchema.shape).optional(),
    pickupCostMinor: z.int().nonnegative().safe().default(0),
    pickupCurrency: z.enum(catalogCurrencies).optional(),
  }),
  weight: z.strictObject({
    ...common,
    type: z.literal("weight"),
    weightRate: z.strictObject(weightShippingRateSchema.shape).optional(),
  }),
};
const methodConfig = z.discriminatedUnion("type", [
  configSchemas.flat,
  configSchemas.free,
  configSchemas.pickup,
  configSchemas.weight,
]);
const zoneSchema = z.strictObject({
  sourceId,
  name: common.name,
  configuration: shippingZoneConfigurationSchema,
});
const methodSchema = z
  .strictObject({ sourceId, zoneId: sourceId, config: methodConfig })
  .superRefine(({ zoneId, config }, context) => {
    const parsed = shippingMethodDocumentSchema.safeParse({ ...config, zone: zoneId });
    if (!parsed.success) {
      context.addIssue({ code: "custom", message: "Invalid shipping method configuration." });
    }
    if (config.type === "flat") {
      const expressions = [
        config.flatRateCostExpression,
        config.flatRateNoClassCostExpression,
        ...config.flatRateClassCosts.map(({ expression }) => expression),
      ];
      if (
        expressions.some(
          (expression) => expression && !isSupportedShippingCostExpression(expression),
        )
      ) {
        context.addIssue({ code: "custom", message: "Invalid shipping cost expression." });
      }
    }
    if (config.type === "free" && !freeShippingMethodRuleSchema.safeParse(config).success) {
      context.addIssue({ code: "custom", message: "Invalid free shipping rule." });
    }
  });
export const shippingSetupBundleSchema = z
  .strictObject({
    formatVersion: z.literal(1),
    namespace: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/),
    zones: z.array(zoneSchema).max(500),
    methods: z.array(methodSchema).max(2000),
  })
  .superRefine(({ zones, methods }, context) => {
    const zoneIds = new Set(zones.map(({ sourceId: id }) => id));
    if (
      zoneIds.size !== zones.length ||
      new Set(methods.map(({ sourceId: id }) => id)).size !== methods.length ||
      methods.some(({ zoneId }) => !zoneIds.has(zoneId))
    ) {
      context.addIssue({
        code: "custom",
        message: "Shipping IDs must be unique and methods must reference a bundled zone.",
      });
    }
  });
export const shippingClassMappingsSchema = z
  .array(z.strictObject({ sourceId, targetId: sourceId }))
  .max(2000)
  .refine(
    (items) =>
      new Set(items.map(({ sourceId: id }) => id)).size === items.length &&
      new Set(items.map(({ targetId }) => targetId)).size === items.length,
  );
type Bundle = z.infer<typeof shippingSetupBundleSchema>;
type Mapping = z.infer<typeof shippingClassMappingsSchema>;
type Transaction = Parameters<Parameters<StorageAdapter["transaction"]>[0]>[0];

function importedId(namespace: string, kind: "zone" | "method", id: string) {
  const hash = createHash("sha256")
    .update(JSON.stringify([namespace, kind, id]))
    .digest("hex");
  return `shipping-${kind}-import-${hash}`;
}

function portableMethod(doc: unknown) {
  const parsed = shippingMethodDocumentSchema.parse(doc);
  return configSchemas[parsed.type]
    .strip()
    .parse({ ...parsed, pickup: parsed.pickup ?? undefined });
}

async function readCollection(tx: Transaction, collection: string, maximum: number) {
  const rows: Awaited<ReturnType<Transaction["queryDocuments"]>>["items"] = [];
  while (true) {
    const page = await tx.queryDocuments({
      collections: [collection],
      publishedOnly: false,
      sort: { field: "id", dir: "asc" },
      limit: 100,
      offset: rows.length,
    });
    rows.push(...page.items);
    if (rows.length > maximum || page.total > maximum) {
      throw new CmsError("Shipping setup exceeds the supported transfer size.", "CONFLICT");
    }
    if (!page.items.length || rows.length >= page.total) {
      break;
    }
  }
  return rows.filter((row) => !row.deletedAt);
}

export async function exportShippingSetup(tx: Transaction, namespace: string) {
  const zones = await readCollection(tx, shippingZoneCollection.name, 500);
  const methods = await readCollection(tx, shippingMethodCollection.name, 2000);
  return shippingSetupBundleSchema.parse({
    formatVersion: 1,
    namespace,
    zones: zones.map(({ id, doc }) => {
      const { name, order, locations, postcodes, cities } = shippingZoneCandidateFromDocument(
        id,
        doc,
      );
      return { sourceId: id, name, configuration: { order, locations, postcodes, cities } };
    }),
    methods: methods.map(({ id, doc }) => {
      const parsed = shippingMethodDocumentSchema.parse(doc);
      return { sourceId: id, zoneId: parsed.zone, config: portableMethod(doc) };
    }),
  });
}

export async function planShippingSetup(tx: Transaction, bundle: Bundle, mappings: Mapping) {
  const classMap = new Map(mappings.map(({ sourceId: from, targetId }) => [from, targetId]));
  const usedClasses = new Set(
    bundle.methods.flatMap(({ config }) =>
      config.type === "flat"
        ? config.flatRateClassCosts.map(({ shippingClassId }) => shippingClassId)
        : [],
    ),
  );
  if (mappings.length !== usedClasses.size || [...usedClasses].some((id) => !classMap.has(id))) {
    throw new CmsError(
      "Provide one target mapping for every referenced shipping class.",
      "BAD_REQUEST",
    );
  }
  for (const targetId of classMap.values()) {
    const record = await tx.getDocument(shippingClassCollection.name, targetId);
    if (!record || record.deletedAt || typeof record.doc.slug !== "string") {
      throw new CmsError("A target shipping class is unavailable.", "CONFLICT");
    }
  }
  const zoneIds = new Map(
    bundle.zones.map(({ sourceId: id }) => [id, importedId(bundle.namespace, "zone", id)]),
  );
  const documents = [
    ...bundle.zones.map(({ sourceId: id, name, configuration }) => ({
      collection: shippingZoneCollection.name,
      id: zoneIds.get(id)!,
      document: { name, ...configuration, published: false },
    })),
    ...bundle.methods.map(({ sourceId: id, zoneId, config }) => {
      const zone = zoneIds.get(zoneId);
      if (!zone) {
        throw new CmsError("Shipping zone mapping is missing.", "BAD_REQUEST");
      }
      const mapped =
        config.type === "flat"
          ? {
              ...config,
              flatRateClassCosts: config.flatRateClassCosts.map((cost) => ({
                ...cost,
                shippingClassId: classMap.get(cost.shippingClassId)!,
              })),
            }
          : config;
      shippingMethodDocumentSchema.parse({ ...mapped, zone });
      return {
        collection: shippingMethodCollection.name,
        id: importedId(bundle.namespace, "method", id),
        document: { ...mapped, zone, published: false },
      };
    }),
  ];
  const pending: typeof documents = [];
  let unchanged = 0;
  for (const item of documents) {
    const existing = await tx.getDocument(item.collection, item.id);
    if (!existing) {
      pending.push(item);
      continue;
    }
    const expected =
      item.collection === shippingZoneCollection.name
        ? shippingZoneCandidateFromDocument(item.id, item.document)
        : { zone: "unused", ...portableMethod(item.document) };
    const actual =
      item.collection === shippingZoneCollection.name
        ? shippingZoneCandidateFromDocument(item.id, existing.doc)
        : { zone: existing.doc.zone, ...portableMethod(existing.doc) };
    const comparable =
      item.collection === shippingZoneCollection.name
        ? expected
        : { ...expected, zone: "zone" in item.document ? item.document.zone : undefined };
    if (
      existing.deletedAt ||
      existing.doc.published !== false ||
      JSON.stringify(actual) !== JSON.stringify(comparable)
    ) {
      throw new CmsError(
        "An imported shipping record changed. Reconcile it before retrying.",
        "CONFLICT",
      );
    }
    unchanged++;
  }
  return { pending, unchanged };
}

export async function importShippingSetup(
  plan: Awaited<ReturnType<typeof planShippingSetup>>,
  context: CmsOpContext,
) {
  if (!context.session.user?.id) {
    throw new CmsError("Staff identity is required.", "FORBIDDEN");
  }
  for (const { collection, id, document } of plan.pending) {
    await commitDocument(collection, id, document, {
      actor: context.session.user.id,
      ctx: systemContext("import authorized shipping setup"),
      expectedRevision: 0,
      expectedPendingVersion: 0,
      summary: "Imported shipping setup.",
    });
  }
  return { created: plan.pending.length, unchanged: plan.unchanged };
}

export function shippingSetupPreviewToken(bundle: Bundle, mappings: Mapping) {
  return createHash("sha256")
    .update(JSON.stringify([bundle, mappings]))
    .digest("hex");
}
