import { CmsError } from "@tanstack/cms-core";
import { getStorage } from "@tanstack/cms-core/server";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { productCollection } from "./collections/index.ts";
import { isCanonicalTaxClass } from "./tax-class.ts";
import type { ProductTaxStatus } from "./types.ts";

const productTaxProfileSchema = z.object({
  taxStatus: z.enum(["taxable", "shipping", "none"]).default("taxable"),
  taxClass: z.string().default("").refine(isCanonicalTaxClass),
});

export type PublishedProductTaxProfile = Readonly<{
  productId: string;
  taxStatus: ProductTaxStatus;
  taxClass: string;
}>;

function invalidCatalogTaxProfile() {
  return new CmsError("A published product tax profile is invalid.", "CONFLICT", {
    reason: "CATALOG_TAX_PROFILE_INVALID",
  });
}

function unavailableCatalogTaxProfile() {
  return new CmsError("Published product tax profiles are unavailable.", "INTERNAL", {
    reason: "CATALOG_TAX_PROFILE_UNAVAILABLE",
  });
}

/** Read tax-only fields for already-public products without exposing the staff-only profile. */
export async function loadPublishedProductTaxProfiles(
  productIds: ReadonlyArray<string>,
  storage?: Pick<StorageOps, "getDocument">,
): Promise<ReadonlyMap<string, PublishedProductTaxProfile>> {
  const parsedProductIds = z
    .array(z.string().refine((id) => id.trim() !== ""))
    .max(500)
    .safeParse(productIds);
  if (!parsedProductIds.success) {
    throw new TypeError("Published catalog product ids are invalid");
  }
  const ids: Array<string> = [...new Set(parsedProductIds.data)];
  let source: Pick<StorageOps, "getDocument">;
  try {
    source = storage ?? (await getStorage());
  } catch {
    throw unavailableCatalogTaxProfile();
  }

  const profiles = new Map<string, PublishedProductTaxProfile>();
  for (let offset = 0; offset < ids.length; offset += 32) {
    let records: Array<Awaited<ReturnType<StorageOps["getDocument"]>>>;
    try {
      records = await Promise.all(
        ids.slice(offset, offset + 32).map((id) => source.getDocument(productCollection.name, id)),
      );
    } catch {
      throw unavailableCatalogTaxProfile();
    }
    for (const [index, record] of records.entries()) {
      const productId = ids[offset + index];
      if (!productId || !record || !record.published || record.deletedAt) {
        throw invalidCatalogTaxProfile();
      }
      const parsed = productTaxProfileSchema.safeParse(record.doc);
      if (!parsed.success) {
        throw invalidCatalogTaxProfile();
      }
      profiles.set(productId, {
        productId,
        taxStatus: parsed.data.taxStatus,
        taxClass: parsed.data.taxClass,
      });
    }
  }
  return profiles;
}
