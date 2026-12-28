import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { taxRateCollection } from "./collections/index.ts";
import { parseTaxRateCsv, serializeTaxRateCsv, TAX_RATE_CSV_MAX_BYTES } from "./tax-rate-csv.ts";
import { taxRateCandidateFromDocument } from "./tax-rates.server.ts";

const importInput = z.strictObject({ csv: z.string().min(1).max(TAX_RATE_CSV_MAX_BYTES) });
const importWithRetryInput = importInput.extend({ deduplicate: z.boolean().optional() });
const exportInput = z.strictObject({});
const exportDocumentSchema = z.object({
  name: z.string().trim().min(1),
  country: z.string().trim().min(1),
  region: z.string().default(""),
  rateBps: z.int().nonnegative().safe(),
  priority: z.int().nonnegative().safe().default(0),
  taxClass: z.string().default(""),
  postcodes: z.array(z.object({ pattern: z.string().trim().min(1) })).default([]),
  cities: z.array(z.object({ city: z.string().trim().min(1) })).default([]),
  compound: z.boolean().default(false),
  shipping: z.boolean().default(true),
});

async function requireStaff(context: CmsOpContext, action: "read" | "publish") {
  const { request, session } = context;
  if (
    !request ||
    !["api", "human"].includes(context.actor) ||
    session.agent ||
    !session.isAuthenticated ||
    !session.user?.id ||
    !session.role ||
    session.scope?.apiKeyId ||
    session.scope?.collections
  ) {
    throw new CmsError(
      "Tax-rate administration requires an authenticated CMS staff session.",
      "FORBIDDEN",
    );
  }
  const { assertCollectionAccess } = await import("@tanstack/cms-core/server");
  assertCollectionAccess(session, taxRateCollection.name, action);
  return { actor: session.user.id, session };
}

function requireAtomicStorage(storage: {
  transactionMode?: "atomic" | "batch" | "composite";
  readOnly?: boolean;
}) {
  if (
    storage.readOnly ||
    storage.transactionMode === "batch" ||
    storage.transactionMode === "composite"
  ) {
    throw new CmsError(
      "Tax-rate CSV import requires writable storage with atomic transactions.",
      "NOT_CONFIGURED",
    );
  }
}

async function previewCsv(csv: string, storage: Pick<StorageOps, "queryDocuments">) {
  const { loadPublishedTaxClassSlugs } = await import("./tax-classes.server.ts");
  const knownClasses = await loadPublishedTaxClassSlugs(storage);
  return parseTaxRateCsv(csv, knownClasses);
}

async function taxCsvDigest(csv: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(csv));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function taxRateDocument(row: ReturnType<typeof parseTaxRateCsv>["rows"][number]) {
  return {
    name: row.name,
    country: row.country,
    region: row.region,
    rateBps: row.rateBps,
    priority: row.priority,
    taxClass: row.taxClass,
    postcodes: row.postcodes.map((pattern) => ({ pattern })),
    cities: row.cities.map((city) => ({ city })),
    compound: row.compound,
    shipping: row.shipping,
    published: true,
  };
}

const retryDocumentSchema = exportDocumentSchema.extend({ published: z.literal(true) });

function matchesImportedRate(document: unknown, expected: ReturnType<typeof taxRateDocument>) {
  const parsed = retryDocumentSchema.safeParse(document);
  return parsed.success && JSON.stringify(parsed.data) === JSON.stringify(expected);
}

export function taxRateCsvOps() {
  return [
    defineOp({
      name: "tancommercePreviewTaxRateCsv",
      method: "POST",
      access: "content.publish",
      description: "Validate a WooCommerce tax-rate CSV before importing it.",
      input: importInput,
      async run(input, context) {
        await requireStaff(context, "publish");
        const { getStorage } = await import("@tanstack/cms-core/server");
        const storage = await getStorage();
        const parsed = await previewCsv(input.csv, storage);
        return parsed.errors.length > 0
          ? { status: "invalid" as const, count: 0, errors: parsed.errors }
          : { status: "ready" as const, count: parsed.rows.length, errors: [] };
      },
    }),
    defineOp({
      name: "tancommerceImportTaxRateCsv",
      method: "POST",
      access: "content.publish",
      description: "Import a validated WooCommerce tax-rate CSV atomically.",
      input: importWithRetryInput,
      async run(input, context) {
        const staff = await requireStaff(context, "publish");
        const { commitDocument, getStorage } = await import("@tanstack/cms-core/server");
        const storage = await getStorage();
        requireAtomicStorage(storage);

        return storage.transaction(async (transaction) => {
          if (input.deduplicate) {
            if (!transaction.lockCollection) {
              throw new CmsError(
                "Retry-safe tax imports require collection locking.",
                "NOT_CONFIGURED",
              );
            }
            await transaction.lockCollection(taxRateCollection.name);
          }
          const parsed = await previewCsv(input.csv, transaction);
          if (parsed.errors.length > 0) {
            return { status: "invalid" as const, count: 0, errors: parsed.errors };
          }

          const digest = input.deduplicate ? await taxCsvDigest(input.csv) : null;
          let created = 0;
          let unchanged = 0;
          for (const [index, row] of parsed.rows.entries()) {
            const id = digest
              ? `tax-rate-import-${digest}-${index}`
              : `tax-rate-${crypto.randomUUID()}`;
            const document = taxRateDocument(row);
            if (digest) {
              const existing = await transaction.getDocument(taxRateCollection.name, id);
              if (existing) {
                if (
                  existing.deletedAt ||
                  !existing.published ||
                  !matchesImportedRate(existing.doc, document)
                ) {
                  throw new CmsError(
                    "A previously imported tax rate changed. Reconcile it before retrying.",
                    "CONFLICT",
                  );
                }
                unchanged++;
                continue;
              }
            }
            await commitDocument(taxRateCollection.name, id, document, {
              actor: staff.actor,
              session: staff.session,
              ctx: context.access,
              expectedRevision: 0,
              expectedPendingVersion: 0,
              summary: `Imported tax rate from CSV row ${row.row}.`,
            });
            created++;
          }

          return {
            status: "imported" as const,
            count: created,
            ...(digest ? { unchanged } : null),
            errors: [],
          };
        });
      },
    }),
    defineOp({
      name: "tancommerceExportTaxRates",
      method: "GET",
      access: "content.read",
      description: "Export published tax rates in the WooCommerce ten-column CSV format.",
      input: exportInput,
      async run(_input, context) {
        await requireStaff(context, "read");
        const { getStorage } = await import("@tanstack/cms-core/server");
        const storage = await getStorage();
        const records = [];
        let offset = 0;
        while (true) {
          const page = await storage.queryDocuments({
            collections: [taxRateCollection.name],
            publishedOnly: true,
            sort: { field: "id", dir: "asc" },
            limit: 100,
            offset,
          });
          for (const row of page.items) {
            if (!row.published || row.deletedAt) {
              continue;
            }
            const parsed = exportDocumentSchema.safeParse(row.doc);
            if (!row.id.trim() || !parsed.success) {
              throw new CmsError("Published tax-rate configuration is invalid.", "CONFLICT");
            }
            const candidate = taxRateCandidateFromDocument(row.id, parsed.data);
            records.push({
              name: parsed.data.name,
              country: parsed.data.country,
              region: parsed.data.region,
              postcodes: candidate.postcodes,
              cities: candidate.cities,
              rateBps: parsed.data.rateBps,
              priority: parsed.data.priority,
              compound: parsed.data.compound,
              shipping: parsed.data.shipping,
              taxClass: parsed.data.taxClass,
            });
            if (records.length > 5000) {
              throw new CmsError("Tax-rate export exceeds the supported row limit.", "CONFLICT");
            }
          }
          offset += page.items.length;
          if (page.items.length === 0 || offset >= page.total) {
            break;
          }
        }

        try {
          return { csv: serializeTaxRateCsv(records), count: records.length };
        } catch {
          throw new CmsError("Tax rates contain data that cannot be exported safely.", "CONFLICT");
        }
      },
    }),
  ];
}
