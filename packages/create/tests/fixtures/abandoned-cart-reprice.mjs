import { closeStore, commitDocument, getStorage, systemContext } from "@tanstack/cms-core/server";
import "../src/cms.server.ts";

try {
  const collection = "product_variant";
  const id = "demo-stoneware-mug-sand";
  const storage = await getStorage();
  const variant = await storage.getDocument(collection, id);
  if (!variant || variant.deletedAt) {
    throw new Error("Missing generated demo variant.");
  }
  await commitDocument(
    collection,
    id,
    { ...variant.doc, priceCents: 3100 },
    {
      ctx: systemContext("reprice a generated-storefront test product"),
      expectedRevision: variant.doc._revision,
      expectedPendingVersion: 0,
    },
  );
} finally {
  await closeStore();
}
