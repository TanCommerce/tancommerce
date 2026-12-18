import { CmsError } from "@tanstack/cms-core";
import { getStorage } from "@tanstack/cms-core/server";
import type { IndexedDocumentRecord, StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { storeSettingsCollection, taxClassCollection } from "./collections/index.ts";
import { shippingTaxClassPolicyFromSetting } from "./shipping-tax-class.ts";
import { isAdditionalTaxClassSlug } from "./tax-class.ts";
import type { CheckoutShippingTaxClass } from "./shipping-tax-class.ts";

export const STORE_SHIPPING_TAX_CLASS_SETTING_ID = "shipping-tax-class";
export const STORE_SHIPPING_TAX_CLASS_SETTING_KEY = "shipping_tax_class";

const storeSettingSchema = z.object({ key: z.string(), valueJson: z.unknown() });
const taxClassDocumentSchema = z.object({
  name: z.string().trim().min(1),
  slug: z.string().refine(isAdditionalTaxClassSlug),
  order: z.int().nonnegative().safe().optional(),
});
const TAX_CLASS_PAGE_SIZE = 100;

type StoreTaxSettingRecord = Pick<IndexedDocumentRecord, "doc" | "deletedAt"> | null;

export type StoreShippingTaxClassPolicy = Readonly<{
  policy: CheckoutShippingTaxClass;
  /** Private configuration revision included in the checkout quote version. */
  version: string;
}>;

function invalidStoreShippingTaxClass() {
  return new CmsError("Store shipping tax-class configuration is invalid.", "CONFLICT", {
    reason: "STORE_SHIPPING_TAX_CLASS_INVALID",
  });
}

function unavailableStoreShippingTaxClass() {
  return new CmsError("Store shipping tax-class configuration is unavailable.", "INTERNAL", {
    reason: "STORE_SHIPPING_TAX_CLASS_UNAVAILABLE",
  });
}

/** Resolve a saved setting against the currently published tax classes. */
function storeShippingTaxClassPolicyFromRecords(
  setting: StoreTaxSettingRecord,
  rows: ReadonlyArray<IndexedDocumentRecord>,
): StoreShippingTaxClassPolicy {
  const classRows: Array<{
    id: string;
    name: string;
    slug: string;
    order: number;
    revision: unknown;
  }> = [];
  const removedClassRows: Array<{ id: string; slug: string; revision: unknown }> = [];
  for (const row of rows) {
    if (!row.published) {
      continue;
    }
    const parsed = taxClassDocumentSchema.safeParse(row.doc);
    if (!row.id.trim() || !parsed.success) {
      throw invalidStoreShippingTaxClass();
    }
    if (row.deletedAt) {
      removedClassRows.push({
        id: row.id,
        slug: parsed.data.slug,
        revision: row.doc._revision ?? null,
      });
    } else {
      classRows.push({
        id: row.id,
        name: parsed.data.name,
        slug: parsed.data.slug,
        order: parsed.data.order ?? 0,
        revision: row.doc._revision ?? null,
      });
    }
  }
  const publishedClassSlugs = new Set(classRows.map(({ slug }) => slug));
  const removedClassSlugs = new Set(removedClassRows.map(({ slug }) => slug));
  if (
    publishedClassSlugs.size !== classRows.length ||
    removedClassSlugs.size !== removedClassRows.length ||
    [...removedClassSlugs].some((slug) => publishedClassSlugs.has(slug))
  ) {
    throw invalidStoreShippingTaxClass();
  }
  classRows.sort((left, right) => {
    if (left.order !== right.order) {
      return left.order - right.order;
    }
    if (left.name !== right.name) {
      return left.name < right.name ? -1 : 1;
    }
    return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
  });

  let value: unknown = "inherit";
  let settingRevision: unknown = null;
  if (setting && !setting.deletedAt) {
    const parsedSetting = storeSettingSchema.safeParse(setting.doc);
    if (!parsedSetting.success || parsedSetting.data.key !== STORE_SHIPPING_TAX_CLASS_SETTING_KEY) {
      throw invalidStoreShippingTaxClass();
    }
    value = parsedSetting.data.valueJson;
    settingRevision = setting.doc._revision ?? null;
  }

  let policy: CheckoutShippingTaxClass;
  try {
    policy = shippingTaxClassPolicyFromSetting({
      value,
      classOrder: classRows.map(({ slug }) => slug),
      publishedClassSlugs,
      removedClassSlugs,
    });
  } catch {
    throw invalidStoreShippingTaxClass();
  }

  return {
    policy,
    version: JSON.stringify([
      settingRevision,
      value,
      classRows.map(({ id, slug, order, revision }) => [id, slug, order, revision]),
      removedClassRows
        .map(({ id, slug, revision }) => [id, slug, revision])
        .sort(([leftId], [rightId]) =>
          String(leftId) < String(rightId) ? -1 : String(leftId) > String(rightId) ? 1 : 0,
        ),
    ]),
  };
}

/** Load the private store policy and active or removed classes used for shipping tax. */
export async function loadStoreShippingTaxClassPolicy(
  storage?: Pick<StorageOps, "getDocument" | "queryDocuments">,
): Promise<StoreShippingTaxClassPolicy> {
  let source: Pick<StorageOps, "getDocument" | "queryDocuments">;
  try {
    source = storage ?? (await getStorage());
  } catch {
    throw unavailableStoreShippingTaxClass();
  }

  let setting: Awaited<ReturnType<StorageOps["getDocument"]>>;
  try {
    setting = await source.getDocument(
      storeSettingsCollection.name,
      STORE_SHIPPING_TAX_CLASS_SETTING_ID,
    );
  } catch {
    throw unavailableStoreShippingTaxClass();
  }

  const rows: Array<IndexedDocumentRecord> = [];
  let offset = 0;
  while (true) {
    let page: Awaited<ReturnType<StorageOps["queryDocuments"]>>;
    try {
      page = await source.queryDocuments({
        collections: [taxClassCollection.name],
        publishedOnly: false,
        includeDeleted: true,
        sort: { field: "id", dir: "asc" },
        limit: TAX_CLASS_PAGE_SIZE,
        offset,
      });
    } catch {
      throw unavailableStoreShippingTaxClass();
    }
    rows.push(...page.items);
    offset += page.items.length;
    if (page.items.length === 0 || offset >= page.total) {
      break;
    }
  }

  return storeShippingTaxClassPolicyFromRecords(setting, rows);
}
