import { createHash } from "node:crypto";
import { CmsError } from "@tanstack/cms-core";
import { commitDocument } from "@tanstack/cms-core/server";
import type { StorageAdapter } from "@tanstack/cms-core/server";
import { z } from "zod";
import { taxClassCollection } from "./collections/index.ts";
import { isAdditionalTaxClassSlug } from "./tax-class.ts";

type Transaction = Parameters<Parameters<StorageAdapter["transaction"]>[0]>[0];
const taxClass = z.strictObject({
  name: z.string().trim().min(1).max(256),
  slug: z.string().refine(isAdditionalTaxClassSlug),
  order: z.int().nonnegative().safe(),
});
export const taxClassBundleSchema = z.strictObject({
  formatVersion: z.literal(1),
  classes: z
    .array(taxClass)
    .max(500)
    .refine(
      (classes) => new Set(classes.map(({ slug }) => slug)).size === classes.length,
      "Tax class slugs must be unique.",
    ),
});
type Bundle = z.infer<typeof taxClassBundleSchema>;

async function readClasses(tx: Transaction) {
  const records: Awaited<ReturnType<Transaction["queryDocuments"]>>["items"] = [];
  while (true) {
    const page = await tx.queryDocuments({
      collections: [taxClassCollection.name],
      publishedOnly: false,
      includeDeleted: true,
      sort: { field: "id", dir: "asc" },
      limit: 100,
      offset: records.length,
    });
    if (page.total > 500 || records.length + page.items.length > 500) {
      throw new CmsError("Tax classes exceed the supported transfer size.", "CONFLICT");
    }
    records.push(...page.items);
    if (!page.items.length || records.length >= page.total) {
      break;
    }
  }
  return records;
}

export async function exportTaxClasses(tx: Transaction) {
  const classes = [];
  for (const row of await readClasses(tx)) {
    if (!row.published || row.deletedAt) {
      continue;
    }
    const parsed = taxClass.safeParse({
      name: row.doc.name,
      slug: row.doc.slug,
      order: row.doc.order ?? 0,
    });
    if (!parsed.success) {
      throw new CmsError("A published tax class is invalid.", "CONFLICT");
    }
    classes.push(parsed.data);
  }
  return taxClassBundleSchema.parse({ formatVersion: 1, classes });
}

export async function planTaxClasses(tx: Transaction, bundle: Bundle) {
  const existing = await readClasses(tx);
  const pending: Array<{ id: string; document: Bundle["classes"][number] }> = [];
  let unchanged = 0;
  for (const document of bundle.classes) {
    const matches = existing.filter((row) => row.doc.slug === document.slug);
    if (matches.length) {
      const row = matches[0];
      if (
        matches.length !== 1 ||
        !row ||
        row.deletedAt ||
        !row.published ||
        row.doc.name !== document.name ||
        (row.doc.order ?? 0) !== document.order
      ) {
        throw new CmsError(
          "A tax class conflicts with the target. Reconcile it before retrying.",
          "CONFLICT",
        );
      }
      unchanged++;
    } else {
      const id = "tax-class-import-" + createHash("sha256").update(document.slug).digest("hex");
      if (await tx.getDocument(taxClassCollection.name, id)) {
        throw new CmsError("A tax class import ID is already in use.", "CONFLICT");
      }
      pending.push({ id, document });
    }
  }
  if (existing.length + pending.length > 500) {
    throw new CmsError("Tax class import would exceed the supported transfer size.", "CONFLICT");
  }
  return { pending, unchanged };
}

export function taxClassPreviewToken(bundle: Bundle) {
  return createHash("sha256").update(JSON.stringify(bundle)).digest("hex");
}

export async function importTaxClasses(
  plan: Awaited<ReturnType<typeof planTaxClasses>>,
  actor: string,
  context: Parameters<typeof commitDocument>[3],
) {
  for (const { id, document } of plan.pending) {
    await commitDocument(
      taxClassCollection.name,
      id,
      { ...document, published: true },
      {
        ...context,
        actor,
        expectedRevision: 0,
        expectedPendingVersion: 0,
        summary: "Imported additional tax class.",
      },
    );
  }
  return { created: plan.pending.length, unchanged: plan.unchanged };
}
