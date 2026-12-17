import { CmsError } from "@tanstack/cms-core";
import { getStorage } from "@tanstack/cms-core/server";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { taxRateCollection } from "./collections/index.ts";
import type { TaxRateCandidate } from "./tax-rates.ts";

const taxRateDocumentSchema = z.object({
  country: z.string().trim().min(1),
  region: z.string().trim().optional().default(""),
  rateBps: z.int().nonnegative().safe(),
  priority: z.int().nonnegative().safe().default(0),
  taxClass: z
    .string()
    .default("")
    .refine((value) => value === "" || /^[a-z0-9][a-z0-9_-]*$/.test(value)),
  postcodes: z.array(z.object({ pattern: z.string().trim().min(1) })).default([]),
  cities: z.array(z.object({ city: z.string().trim().min(1) })).default([]),
  compound: z.boolean().default(false),
  shipping: z.boolean().default(true),
});

const invalidTaxConfiguration = () =>
  new CmsError("Published tax-rate configuration is invalid.", "CONFLICT", {
    reason: "TAX_CONFIGURATION_INVALID",
  });

const unavailableTaxConfiguration = () =>
  new CmsError("Published tax rates are unavailable.", "INTERNAL", {
    reason: "TAX_CONFIGURATION_UNAVAILABLE",
  });

/** Convert a stored CMS tax-rate document to the matcher input shape. */
export function taxRateCandidateFromDocument(id: string, doc: unknown): TaxRateCandidate {
  const parsed = taxRateDocumentSchema.safeParse(doc);
  if (!id.trim() || !parsed.success) {
    throw invalidTaxConfiguration();
  }

  return {
    id,
    country: parsed.data.country === "*" ? "" : parsed.data.country,
    region: parsed.data.region === "*" ? "" : parsed.data.region,
    rateBps: parsed.data.rateBps,
    priority: parsed.data.priority,
    taxClass: parsed.data.taxClass,
    postcodes: parsed.data.postcodes.some(({ pattern }) => pattern === "*")
      ? []
      : parsed.data.postcodes.map(({ pattern }) => pattern),
    cities: parsed.data.cities.some(({ city }) => city === "*")
      ? []
      : parsed.data.cities.map(({ city }) => city),
    compound: parsed.data.compound,
    shipping: parsed.data.shipping,
  };
}

const TAX_RATE_PAGE_SIZE = 100;

/** Load published, non-deleted tax records using TanStack CMS server storage. */
export async function loadPublishedTaxRateCandidates(
  storage?: Pick<StorageOps, "queryDocuments">,
): Promise<Array<TaxRateCandidate>> {
  let source: Pick<StorageOps, "queryDocuments">;
  try {
    source = storage ?? (await getStorage());
  } catch {
    throw unavailableTaxConfiguration();
  }

  const candidates: Array<TaxRateCandidate> = [];
  let offset = 0;
  while (true) {
    let page: Awaited<ReturnType<StorageOps["queryDocuments"]>>;
    try {
      page = await source.queryDocuments({
        collections: [taxRateCollection.name],
        publishedOnly: true,
        sort: { field: "id", dir: "asc" },
        limit: TAX_RATE_PAGE_SIZE,
        offset,
      });
    } catch {
      throw unavailableTaxConfiguration();
    }

    for (const row of page.items) {
      if (!row.published || row.deletedAt) {
        continue;
      }
      candidates.push(taxRateCandidateFromDocument(row.id, row.doc));
    }

    offset += page.items.length;
    if (page.items.length === 0 || offset >= page.total) {
      break;
    }
  }

  return candidates;
}

/** Load only the customer-facing names for published rates selected in a checkout breakdown. */
export async function loadPublishedTaxRateDisplayNames(
  rateIds: ReadonlyArray<number | string>,
  storage?: Pick<StorageOps, "getDocument">,
): Promise<Array<{ rateId: string; name: string }>> {
  let source: Pick<StorageOps, "getDocument">;
  try {
    source = storage ?? (await getStorage());
  } catch {
    throw unavailableTaxConfiguration();
  }

  const ids = [...new Set(rateIds.map(String))];
  let records: Array<Awaited<ReturnType<StorageOps["getDocument"]>>>;
  try {
    records = await Promise.all(ids.map((id) => source.getDocument(taxRateCollection.name, id)));
  } catch {
    throw unavailableTaxConfiguration();
  }

  return records.flatMap((record, index) => {
    if (!record || !record.published || record.deletedAt) {
      return [];
    }
    const value = record.doc.name;
    if (typeof value !== "string") {
      return [];
    }
    const characters: Array<string> = [];
    for (const character of value) {
      const code = character.codePointAt(0) ?? 0;
      if (code >= 32 && (code < 127 || code > 159)) {
        characters.push(character);
      }
    }
    let name = characters.join("").trim();
    let codePoints = 0;
    let end = 0;
    for (const character of name) {
      if (codePoints === 128) {
        break;
      }
      codePoints += 1;
      end += character.length;
    }
    name = name.slice(0, end);
    const rateId = ids[index];
    return name && rateId ? [{ rateId, name }] : [];
  });
}
