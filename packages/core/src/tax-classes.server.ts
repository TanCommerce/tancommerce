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

/** Load only published additional classes through server storage. */
export async function loadPublishedTaxClassSlugs(
  storage?: Pick<StorageOps, "queryDocuments">,
): Promise<ReadonlySet<string>> {
  let source: Pick<StorageOps, "queryDocuments">;
  try {
    source = storage ?? (await getStorage());
  } catch {
    throw unavailableTaxClassConfiguration();
  }

  const slugs = new Set<string>();
  let offset = 0;
  while (true) {
    let page: Awaited<ReturnType<StorageOps["queryDocuments"]>>;
    try {
      page = await source.queryDocuments({
        collections: [taxClassCollection.name],
        publishedOnly: true,
        sort: { field: "id", dir: "asc" },
        limit: TAX_CLASS_PAGE_SIZE,
        offset,
      });
    } catch {
      throw unavailableTaxClassConfiguration();
    }

    for (const row of page.items) {
      if (!row.published || row.deletedAt) {
        continue;
      }
      const parsed = taxClassDocumentSchema.safeParse(row.doc);
      if (!row.id.trim() || !parsed.success || slugs.has(parsed.data.slug)) {
        throw invalidTaxClassConfiguration();
      }
      slugs.add(parsed.data.slug);
    }

    offset += page.items.length;
    if (page.items.length === 0 || offset >= page.total) {
      break;
    }
  }

  return slugs;
}
