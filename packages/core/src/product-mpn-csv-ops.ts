import { createHash } from "node:crypto";
import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import type { IndexedDocumentRecord, StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { STAFF_ROLES } from "./access.ts";
import { productCollection, productVariantCollection } from "./collections/index.ts";
import { tokenizeProductCsv } from "./product-csv-import.ts";
import { PRODUCT_CSV_MAX_BYTES } from "./product-csv.ts";

const inputSchema = z.strictObject({
  csv: z.string().min(1).max(PRODUCT_CSV_MAX_BYTES),
  applyToken: z.hash("sha256").optional(),
});

function invalid(message: string): never {
  throw new CmsError(message, "BAD_REQUEST");
}

export function parseMpnCsv(csv: string) {
  if (Buffer.byteLength(csv, "utf8") > PRODUCT_CSV_MAX_BYTES) {
    invalid("The CSV exceeds 1 MiB.");
  }
  const parsed = tokenizeProductCsv(csv.replace(/^\uFEFF/, ""));
  const [header, ...records] = parsed.records;
  if (parsed.issue || !header || !records.length || records.length > 500) {
    invalid("Provide a valid CSV with 1 to 500 rows.");
  }
  const names = header.cells.map((cell) => cell.trim().toLowerCase());
  const skuIndex = names.indexOf("sku");
  const mpnIndex = names.indexOf("mpn");
  if (names.length > 500 || new Set(names).size !== names.length || skuIndex < 0 || mpnIndex < 0) {
    invalid("Unique SKU and MPN columns are required.");
  }
  const seen = new Set<string>();
  return records.map(({ cells, row }) => {
    const sku = cells[skuIndex] ?? "";
    const mpn = cells[mpnIndex] ?? "";
    if (
      cells.length !== names.length ||
      !sku ||
      sku !== sku.trim() ||
      sku.length > 200 ||
      mpn !== mpn.trim() ||
      mpn.length > 200 ||
      Array.from(sku + mpn).some((character) => (character.codePointAt(0) ?? 0) < 32) ||
      /^[=+\-@]/.test(sku) ||
      /^[=+\-@]/.test(mpn) ||
      seen.has(sku.toLowerCase())
    ) {
      invalid(`Row ${row} has an invalid or duplicate SKU or MPN.`);
    }
    seen.add(sku.toLowerCase());
    return { row, sku, mpn };
  });
}

async function readCatalog(tx: StorageOps, collection: string) {
  const rows: Array<IndexedDocumentRecord> = [];
  while (true) {
    const page = await tx.queryDocuments({
      collections: [collection],
      publishedOnly: false,
      sort: { field: "id", dir: "asc" },
      limit: 100,
      offset: rows.length,
    });
    rows.push(...page.items);
    if (rows.length > 5000) {
      throw new CmsError("The catalog exceeds the supported scan limit.", "CONFLICT");
    }
    if (rows.length >= page.total) {
      return rows.filter((row) => !row.deletedAt);
    }
    if (!page.items.length || rows.length >= 5000) {
      throw new CmsError("The catalog exceeds the supported scan limit.", "CONFLICT");
    }
  }
}

async function requireStaff(context: CmsOpContext, write: boolean) {
  const { session, request } = context;
  if (
    !request ||
    !["api", "human"].includes(context.actor) ||
    session.agent ||
    !session.isAuthenticated ||
    !session.user?.id ||
    !STAFF_ROLES.some((role) => role === session.role) ||
    session.scope?.apiKeyId ||
    session.scope?.collections
  ) {
    throw new CmsError("MPN CSV updates require an authenticated staff session.", "FORBIDDEN");
  }
  const { assertCollectionAccess } = await import("@tanstack/cms-core/server");
  for (const collection of [productCollection, productVariantCollection]) {
    assertCollectionAccess(session, collection.name, "read");
    if (write) {
      assertCollectionAccess(session, collection.name, "update");
      assertCollectionAccess(session, collection.name, "publish");
    }
  }
  return { session, actor: session.user.id };
}

/** Update MPN text on existing published products and variations using unique SKUs. */
export function productMpnCsvOps() {
  return [
    defineOp({
      name: "tancommerceUpdateProductMpnCsv",
      method: "POST",
      access: "content.publish",
      description: "Preview or apply SKU-matched product and variation MPN updates.",
      input: inputSchema,
      async run(input, context) {
        const staff = await requireStaff(context, Boolean(input.applyToken));
        const rows = parseMpnCsv(input.csv);
        const { getStorage, commitDocument } = await import("@tanstack/cms-core/server");
        const storage = await getStorage();
        if (
          storage.readOnly ||
          storage.transactionMode === "batch" ||
          storage.transactionMode === "composite"
        ) {
          throw new CmsError("MPN updates require atomic writable storage.", "NOT_CONFIGURED");
        }
        return storage.transaction(async (tx) => {
          if (!tx.lockCollection) {
            throw new CmsError("MPN updates require collection locks.", "NOT_CONFIGURED");
          }
          for (const collection of [productCollection, productVariantCollection]) {
            await tx.lockCollection(collection.name);
          }
          const [products, variants] = await Promise.all([
            readCatalog(tx, productCollection.name),
            readCatalog(tx, productVariantCollection.name),
          ]);
          const bySku = new Map<
            string,
            Array<{ doc: IndexedDocumentRecord; collection: string }>
          >();
          for (const entry of [
            ...products.map((doc) => ({ doc, collection: productCollection.name })),
            ...variants.map((doc) => ({ doc, collection: productVariantCollection.name })),
          ]) {
            if (typeof entry.doc.doc.sku === "string") {
              const sku = entry.doc.doc.sku.trim().toLowerCase();
              bySku.set(sku, [...(bySku.get(sku) ?? []), entry]);
            }
          }
          const matches = rows.map((row) => {
            const candidates = bySku.get(row.sku.toLowerCase()) ?? [];
            const match = candidates[0];
            if (candidates.length !== 1 || !match || match.doc.doc.published !== true) {
              throw new CmsError(
                `Row ${row.row} needs one published catalog SKU match.`,
                "CONFLICT",
              );
            }
            const previous =
              z.string().max(200).nullable().optional().parse(match.doc.doc.mpn) ?? "";
            const revision = z.int().positive().parse(match.doc.doc._revision);
            return { ...row, ...match, revision, previous, changed: previous !== row.mpn };
          });
          const token = createHash("sha256")
            .update(
              JSON.stringify([
                input.csv,
                matches.map(({ doc, collection, revision }) => [collection, doc.id, revision]),
              ]),
            )
            .digest("hex");
          if (input.applyToken && input.applyToken !== token) {
            throw new CmsError("Catalog changed. Preview the CSV again.", "CONFLICT");
          }
          if (input.applyToken) {
            for (const match of matches) {
              if (match.changed) {
                await commitDocument(
                  match.collection,
                  match.doc.id,
                  {
                    ...match.doc.doc,
                    mpn: match.mpn,
                    published: true,
                  },
                  {
                    ctx: context.access,
                    session: staff.session,
                    actor: staff.actor,
                    expectedRevision: match.revision,
                    expectedPendingVersion: 0,
                    summary: "Updated catalog MPN from CSV.",
                  },
                );
              }
            }
          }
          return {
            status: input.applyToken ? ("updated" as const) : ("ready" as const),
            token,
            changed: matches.filter((match) => match.changed).length,
            unchanged: matches.filter((match) => !match.changed).length,
            changes: matches
              .filter((match) => match.changed)
              .map(({ sku, previous, mpn }) => ({
                sku,
                previous,
                mpn,
              })),
            ignoredColumns: tokenizeProductCsv(
              input.csv.replace(/^\uFEFF/, ""),
            ).records[0].cells.filter(
              (cell) => !["sku", "mpn"].includes(cell.trim().toLowerCase()),
            ),
          };
        });
      },
    }),
  ];
}
