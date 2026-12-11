import type { ReadResult } from "@tanstack/cms-core";
import { listAs, publicContext } from "@tanstack/cms-core/server";
import { parseCatalogVariant } from "./catalog-variant.ts";
import { productCollection, productVariantCollection } from "./collections/index.ts";
import type { Money } from "./money.ts";

export interface CatalogVariant {
  id: string;
  sku: string;
  price: Money;
  inStock: boolean;
}

export interface CatalogProduct {
  id: string;
  title: string;
  description: string;
  image: string | null;
  variants: Array<CatalogVariant>;
}

async function listPublished(collection: string) {
  const context = publicContext();
  const records: Array<ReadResult> = [];
  let cursor: string | undefined;
  do {
    const page = await listAs(context, { collection, cursor, populate: false, limit: 100 });
    records.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return records;
}

/** Read the published catalog using the host application's registered CMS instance. */
export async function readCatalog(): Promise<Array<CatalogProduct>> {
  const [products, variants] = await Promise.all([
    listPublished(productCollection.name),
    listPublished(productVariantCollection.name),
  ]);

  const variantsByProduct = new Map<string, Array<CatalogVariant>>();
  for (const row of variants) {
    const parsed = parseCatalogVariant(row);
    if (!parsed) {
      continue;
    }

    const { id, product, sku, amount, currency, inventory } = parsed;
    const variant = {
      id,
      sku,
      price: { currency, amount },
      inStock: inventory > 0,
    };
    const siblings = variantsByProduct.get(product);
    if (siblings) {
      siblings.push(variant);
    } else {
      variantsByProduct.set(product, [variant]);
    }
  }

  return products.flatMap(({ id, doc }) => {
    const variants = variantsByProduct.get(id);
    return typeof doc.title === "string" && variants
      ? [
          {
            id,
            title: doc.title,
            description: typeof doc.description === "string" ? doc.description : "",
            image: typeof doc.image === "string" && doc.image ? doc.image : null,
            variants,
          },
        ]
      : [];
  });
}
