import { getAs, listAs, systemContext } from "@tanstack/cms-core/server";
import { z } from "zod";

const context = systemContext("Resolve recorded product sales for public catalog ordering", {
  mode: "edit",
});
const lineSchema = z.object({
  variantId: z.string().min(1).max(256),
  quantity: z.int().positive().safe(),
});
const countedStatuses = new Set([
  "on-hold",
  "processing",
  "paid",
  "fulfilled",
  "partially_refunded",
  "refunded",
]);

/** Resolve quantities without exposing order records or customer data to catalog callers. */
export async function readCatalogPopularity(productIds: ReadonlyArray<string>) {
  const visibleIds = new Set(productIds);
  const quantities = new Map<string, bigint>();
  const variantProducts = new Map<string, string | null>();
  if (!visibleIds.size) {
    return quantities;
  }
  let cursor: string | undefined;
  do {
    const page = await listAs(context, {
      collection: "order",
      cursor,
      limit: 100,
      populate: false,
    });
    const lines = page.items.flatMap(({ doc }) => {
      if (typeof doc.status !== "string" || !countedStatuses.has(doc.status)) {
        return [];
      }
      const parsed = z.array(lineSchema).max(500).safeParse(doc.items);
      return parsed.success ? parsed.data : [];
    });
    const missing = [...new Set(lines.map(({ variantId }) => variantId))].filter(
      (id) => !variantProducts.has(id),
    );
    for (let offset = 0; offset < missing.length; offset += 32) {
      const variants = await Promise.all(
        missing.slice(offset, offset + 32).map(async (id) => {
          const row = await getAs(context, {
            collection: "product_variant",
            id,
            populate: false,
            staged: false,
          });
          return [id, typeof row?.doc.product === "string" ? row.doc.product : null] as const;
        }),
      );
      for (const [id, product] of variants) {
        variantProducts.set(id, product);
      }
    }
    for (const { variantId, quantity } of lines) {
      const product = variantProducts.get(variantId);
      if (product && visibleIds.has(product)) {
        quantities.set(product, (quantities.get(product) ?? 0n) + BigInt(quantity));
      }
    }
    cursor = page.nextCursor;
  } while (cursor);
  return quantities;
}
