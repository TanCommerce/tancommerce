import { getAs, systemContext } from "@tanstack/cms-core/server";
import type { ReadResult } from "@tanstack/cms-core";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { variationSelectionConstraints } from "./catalog.ts";
import { productAttributeCollection, productAttributeTermCollection } from "./collections/index.ts";
import { variationTermIdsSchema } from "./variation-selection-schema.ts";

/** Validate saved selections against the current published product and variant. */
export async function validCartVariationSelection(
  product: Pick<ReadResult, "id" | "doc">,
  variant: Pick<ReadResult, "id" | "doc">,
  input: unknown,
  transaction?: StorageOps,
): Promise<Array<string> | null> {
  const selected = variationTermIdsSchema.safeParse(input);
  const assigned = z
    .array(z.string().min(1).max(200))
    .max(1000)
    .safeParse(product.doc.attributeTerms);
  if (
    !selected.success ||
    !assigned.success ||
    new Set(assigned.data).size !== assigned.data.length ||
    product.doc.published !== true ||
    product.doc.productType !== "variable" ||
    variant.doc.published !== true ||
    variant.doc.product !== product.id
  ) {
    return null;
  }
  const read = (collection: string, ids: Array<string>) =>
    transaction
      ? transaction.getDocuments(collection, ids)
      : Promise.all(
          ids.map((id) =>
            getAs(systemContext("Validate published variation selections", { mode: "live" }), {
              collection,
              id,
              populate: false,
            }),
          ),
        ).then((rows) => rows.filter((row): row is ReadResult => row !== null));
  const terms = await read(productAttributeTermCollection.name, assigned.data);
  if (terms.length !== assigned.data.length) {
    return null;
  }
  const grouped = new Map<string, Array<{ id: string; name: string }>>();
  for (const term of terms) {
    if (term.doc.published !== true || typeof term.doc.attribute !== "string") {
      return null;
    }
    const values = grouped.get(term.doc.attribute) ?? [];
    values.push({ id: term.id, name: term.id });
    grouped.set(term.doc.attribute, values);
  }
  const attributes = await read(productAttributeCollection.name, [...grouped.keys()]);
  if (
    attributes.length !== grouped.size ||
    attributes.some((attribute) => attribute.doc.published !== true)
  ) {
    return null;
  }
  const options = [...grouped].map(([id, terms]) => ({ id, name: id, terms }));
  const constraints = variationSelectionConstraints(variant.doc, options);
  const ids = new Set(selected.data);
  if (
    !constraints ||
    options.length !== ids.size ||
    !options.every(({ terms }) => terms.filter(({ id }) => ids.has(id)).length === 1) ||
    !constraints.terms.every((id) => ids.has(id))
  ) {
    return null;
  }
  return [...ids].sort();
}
