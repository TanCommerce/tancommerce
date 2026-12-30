import { createHash } from "node:crypto";
import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import type { IndexedDocumentRecord, StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { STAFF_ROLES } from "./access.ts";
import { parseCatalogVariant } from "./catalog-variant.ts";
import { productCollection, productVariantCollection } from "./collections/index.ts";
import { currencyMinorUnitDigits } from "./currency-minor-units.ts";
import { parseProductCsvMoney, tokenizeProductCsv } from "./product-csv-import.ts";
import { PRODUCT_CSV_MAX_BYTES } from "./product-csv.ts";

const inputSchema = z.strictObject({
  csv: z.string().min(1).max(PRODUCT_CSV_MAX_BYTES),
  applyToken: z.hash("sha256").optional(),
});
const columns = new Set(["type", "sku", "parent", "regular price", "sale price", "stock"]);

function invalid(message: string): never {
  throw new CmsError(message, "BAD_REQUEST");
}

function safeSku(value: string) {
  return (
    value.length > 0 &&
    value.length <= 200 &&
    value === value.trim() &&
    !/^(?:id:|[=+\-@])/i.test(value) &&
    !Array.from(value).some((character) => (character.codePointAt(0) ?? 0) < 32)
  );
}

export function parseVariationUpdateCsv(csv: string) {
  if (Buffer.byteLength(csv, "utf8") > PRODUCT_CSV_MAX_BYTES) {
    invalid("The CSV exceeds 1 MiB.");
  }
  const parsed = tokenizeProductCsv(csv.replace(/^\uFEFF/, ""));
  const [header, ...records] = parsed.records;
  if (parsed.issue || !header || !records.length || records.length > 500) {
    invalid("Provide a valid CSV with 1 to 500 rows.");
  }
  const names = header.cells.map((cell) => cell.trim().toLowerCase());
  if (
    names.length !== new Set(names).size ||
    names.some((name) => !columns.has(name)) ||
    !names.includes("sku") ||
    !names.includes("parent") ||
    !["regular price", "sale price", "stock"].some((name) => names.includes(name))
  ) {
    invalid(
      "Use unique SKU, Parent and at least one of Regular price, Sale price or Stock columns. Type is optional.",
    );
  }
  const seen = new Set<string>();
  return records.map(({ cells, row }) => {
    if (cells.length !== names.length) {
      invalid(`Row ${row} has an unexpected number of columns.`);
    }
    const values = Object.fromEntries(names.map((name, index) => [name, cells[index] ?? ""]));
    const sku = values.sku ?? "";
    const parent = values.parent ?? "";
    if (
      !safeSku(sku) ||
      !safeSku(parent) ||
      seen.has(sku.toLowerCase()) ||
      ("type" in values && values.type?.trim().toLowerCase() !== "variation")
    ) {
      invalid(`Row ${row} needs a unique variation SKU and a parent SKU.`);
    }
    seen.add(sku.toLowerCase());
    return { row, sku, parent, values };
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
    if (rows.length > 5000 || (!page.items.length && rows.length < page.total)) {
      throw new CmsError("The catalog exceeds the supported scan limit.", "CONFLICT");
    }
    if (rows.length >= page.total) {
      return rows.filter((row) => !row.deletedAt);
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
    throw new CmsError(
      "Variation CSV updates require an authenticated staff session.",
      "FORBIDDEN",
    );
  }
  const { assertCollectionAccess } = await import("@tanstack/cms-core/server");
  for (const collection of [productCollection, productVariantCollection]) {
    assertCollectionAccess(session, collection.name, "read");
  }
  if (write) {
    assertCollectionAccess(session, productVariantCollection.name, "update");
    assertCollectionAccess(session, productVariantCollection.name, "publish");
  }
  return { session, actor: session.user.id };
}

function updateFields(
  row: ReturnType<typeof parseVariationUpdateCsv>[number],
  doc: IndexedDocumentRecord["doc"],
  id: string,
) {
  const parsed = parseCatalogVariant({ id, doc });
  if (!parsed || doc.isActive !== true || doc.published !== true) {
    throw new CmsError(`Row ${row.row} needs an active, published, valid variation.`, "CONFLICT");
  }
  const digits = currencyMinorUnitDigits(parsed.currency);
  const fields: {
    priceCents?: number;
    salePriceEnabled?: boolean;
    salePriceCents?: string;
    inventory?: number;
  } = {};
  if ("regular price" in row.values) {
    const amount = parseProductCsvMoney(row.values["regular price"], digits);
    if (amount === undefined) {
      invalid(`Row ${row.row} has an invalid regular price.`);
    }
    fields.priceCents = amount;
  }
  if ("sale price" in row.values) {
    if (doc.saleStartsOn || doc.saleEndsOn) {
      throw new CmsError(`Row ${row.row} has a sale schedule. Edit it separately.`, "CONFLICT");
    }
    const text = row.values["sale price"].trim();
    const amount = text ? parseProductCsvMoney(text, digits) : null;
    if (amount === undefined) {
      invalid(`Row ${row.row} has an invalid sale price.`);
    }
    fields.salePriceEnabled = amount !== null;
    fields.salePriceCents = amount === null ? "" : String(amount);
  }
  if ("stock" in row.values) {
    const text = row.values.stock.trim();
    const quantity = Number(text);
    if (doc.stockSource === "product" || !parsed.trackInventory) {
      throw new CmsError(`Row ${row.row} does not use tracked variation stock.`, "CONFLICT");
    }
    if (!/^\d+$/.test(text) || !Number.isSafeInteger(quantity)) {
      invalid(`Row ${row.row} has an invalid stock quantity.`);
    }
    fields.inventory = quantity;
  }
  const next = { ...doc, ...fields };
  if (next.salePriceEnabled === true) {
    const sale = z.string().regex(/^\d+$/).safeParse(next.salePriceCents);
    if (
      !sale.success ||
      !Number.isSafeInteger(Number(sale.data)) ||
      Number(sale.data) >= Number(next.priceCents)
    ) {
      invalid(`Row ${row.row} needs a sale price below the regular price.`);
    }
  }
  return fields;
}

/** Preview and atomically update a bounded subset of existing Woo variation CSV fields. */
export function variationCsvUpdateOps() {
  return [
    defineOp({
      name: "tancommerceUpdateVariationCsv",
      method: "POST",
      access: "content.publish",
      description: "Preview or apply SKU-matched variation prices and tracked stock.",
      input: inputSchema,
      async run(input, context) {
        const staff = await requireStaff(context, Boolean(input.applyToken));
        const rows = parseVariationUpdateCsv(input.csv);
        const { getStorage, commitDocument } = await import("@tanstack/cms-core/server");
        const storage = await getStorage();
        if (
          storage.readOnly ||
          storage.transactionMode === "batch" ||
          storage.transactionMode === "composite"
        ) {
          throw new CmsError(
            "Variation updates require atomic writable storage.",
            "NOT_CONFIGURED",
          );
        }
        return storage.transaction(async (tx) => {
          if (!tx.lockCollection) {
            throw new CmsError("Variation updates require collection locks.", "NOT_CONFIGURED");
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
            Array<{ doc: IndexedDocumentRecord; kind: "product" | "variant" }>
          >();
          for (const [kind, documents] of [
            ["product", products],
            ["variant", variants],
          ] as const) {
            for (const doc of documents) {
              if (typeof doc.doc.sku === "string" && doc.doc.sku.trim()) {
                const key = doc.doc.sku.trim().toLowerCase();
                bySku.set(key, [...(bySku.get(key) ?? []), { doc, kind }]);
              }
            }
          }
          const matches = rows.map((row) => {
            const candidates = bySku.get(row.sku.toLowerCase()) ?? [];
            const parents = bySku.get(row.parent.toLowerCase()) ?? [];
            const variant = candidates[0];
            const parent = parents[0];
            if (
              candidates.length !== 1 ||
              variant?.kind !== "variant" ||
              parents.length !== 1 ||
              parent?.kind !== "product" ||
              parent.doc.doc.published !== true ||
              parent.doc.doc.productType !== "variable" ||
              variant.doc.doc.product !== parent.doc.id
            ) {
              throw new CmsError(
                `Row ${row.row} needs one published variable parent and its matching variation.`,
                "CONFLICT",
              );
            }
            const revision = z.int().positive().parse(variant.doc.doc._revision);
            const parentRevision = z.int().positive().parse(parent.doc.doc._revision);
            const fields = updateFields(row, variant.doc.doc, variant.doc.id);
            const changes = Object.fromEntries(
              Object.entries(fields).filter(([key, value]) => variant.doc.doc[key] !== value),
            );
            return {
              sku: row.sku,
              doc: variant.doc,
              parent: parent.doc,
              revision,
              parentRevision,
              changes,
            };
          });
          const token = createHash("sha256")
            .update(
              JSON.stringify([
                input.csv,
                matches.map(({ doc, parent, revision, parentRevision }) => [
                  doc.id,
                  revision,
                  parent.id,
                  parentRevision,
                ]),
              ]),
            )
            .digest("hex");
          if (input.applyToken && input.applyToken !== token) {
            throw new CmsError("Catalog changed. Preview the CSV again.", "CONFLICT");
          }
          const changed = matches.filter(({ changes }) => Object.keys(changes).length > 0);
          if (input.applyToken) {
            for (const match of changed) {
              await commitDocument(
                productVariantCollection.name,
                match.doc.id,
                {
                  ...match.doc.doc,
                  ...match.changes,
                  published: true,
                },
                {
                  ctx: context.access,
                  session: staff.session,
                  actor: staff.actor,
                  expectedRevision: match.revision,
                  expectedPendingVersion: 0,
                  summary: "Updated variation prices or stock from CSV.",
                },
              );
            }
          }
          return {
            status: input.applyToken ? ("updated" as const) : ("ready" as const),
            token,
            changed: changed.length,
            unchanged: matches.length - changed.length,
            changes: changed.map(({ sku, changes }) => ({ sku, fields: changes })),
          };
        });
      },
    }),
  ];
}
