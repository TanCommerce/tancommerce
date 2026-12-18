import { CmsError } from "@tanstack/cms-core";
import { getStorage } from "@tanstack/cms-core/server";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { taxClassCollection } from "./collections/index.ts";
import { isAdditionalTaxClassSlug } from "./tax-class.ts";

const taxClassDocumentSchema = z.object({
  name: z.string().trim().min(1),
  slug: z.string().refine(isAdditionalTaxClassSlug),
});

const invalidTaxClassConfiguration = () =>
  new CmsError("Published tax-class configuration is invalid.", "CONFLICT", {
    reason: "TAX_CLASS_CONFIGURATION_INVALID",
  });

const unavailableTaxClassConfiguration = () =>
  new CmsError("Published tax classes are unavailable.", "INTERNAL", {
    reason: "TAX_CLASS_CONFIGURATION_UNAVAILABLE",
  });

const TAX_CLASS_PAGE_SIZE = 100;

/** Load active and soft-deleted published additional classes through server storage. */
export async function loadTaxClassRegistry(
  storage?: Pick<StorageOps, "queryDocuments">,
): Promise<{ active: ReadonlySet<string>; removed: ReadonlySet<string> }> {
  let source: Pick<StorageOps, "queryDocuments">;
  try {
    source = storage ?? (await getStorage());
  } catch {
    throw unavailableTaxClassConfiguration();
  }

  const active = new Set<string>();
  const removed = new Set<string>();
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
      throw unavailableTaxClassConfiguration();
    }

    for (const row of page.items) {
      if (!row.published) {
        continue;
      }
      const parsed = taxClassDocumentSchema.safeParse(row.doc);
      if (!row.id.trim() || !parsed.success) {
        throw invalidTaxClassConfiguration();
      }
      if (row.deletedAt) {
        removed.add(parsed.data.slug);
        continue;
      }
      if (active.has(parsed.data.slug)) {
        throw invalidTaxClassConfiguration();
      }
      active.add(parsed.data.slug);
    }

    offset += page.items.length;
    if (page.items.length === 0 || offset >= page.total) {
      break;
    }
  }

  if ([...removed].some((slug) => active.has(slug))) {
    throw invalidTaxClassConfiguration();
  }
  return { active, removed };
}

/** Load only published, non-deleted additional classes through server storage. */
export async function loadPublishedTaxClassSlugs(
  storage?: Pick<StorageOps, "queryDocuments">,
): Promise<ReadonlySet<string>> {
  return (await loadTaxClassRegistry(storage)).active;
}
