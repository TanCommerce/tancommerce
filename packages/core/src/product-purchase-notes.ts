import { orderEmailBody } from "./customer-order-email.ts";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { productCollection, productVariantCollection } from "./collections/index.ts";

const orderItems = z
  .array(
    z.object({ variantId: z.string().min(1).max(200), shopperHidden: z.literal(true).optional() }),
  )
  .max(500);

/** Read current product notes only after the caller has authorized a confirmed order. */
export async function readProductPurchaseNotes(
  storage: Pick<StorageOps, "getDocument">,
  items: unknown,
) {
  const parsed = orderItems.safeParse(items);
  if (!parsed.success) {
    return [];
  }
  const notes: Array<string> = [];
  const byVariant = new Map<string, string>();
  const byProduct = new Map<string, { note: string; variable: boolean }>();
  for (const { variantId, shopperHidden } of parsed.data) {
    if (shopperHidden) {
      continue;
    }
    let note = byVariant.get(variantId);
    if (note === undefined) {
      const variant = await storage.getDocument(productVariantCollection.name, variantId);
      const productId = variant && !variant.deletedAt ? variant.doc.product : undefined;
      note = "";
      if (typeof productId === "string" && productId.length <= 200) {
        let product = byProduct.get(productId);
        if (!product) {
          const document = await storage.getDocument(productCollection.name, productId);
          const value = document && !document.deletedAt ? document.doc.purchaseNote : undefined;
          product = {
            note: typeof value === "string" && value.length <= 2000 ? value.trim() : "",
            variable: Boolean(
              document && !document.deletedAt && document.doc.productType === "variable",
            ),
          };
          byProduct.set(productId, product);
        }
        const own = variant?.doc.purchaseNote;
        note =
          product.variable && typeof own === "string" && own.length <= 2000 && own.trim()
            ? own.trim()
            : product.note;
      }
      byVariant.set(variantId, note);
    }
    if (note && !notes.includes(note)) {
      notes.push(note);
    }
  }
  return notes;
}

export function withProductPurchaseNotes(text: string, notes: Array<string>) {
  return notes.length ? [text, "Purchase information", ...notes].join("\n") : text;
}

export function productPurchaseEmailBody(text: string, notes: Array<string>) {
  const body = orderEmailBody(withProductPurchaseNotes(text, notes));
  return { ...body, html: body.html.replaceAll("\n", "<br>") };
}
