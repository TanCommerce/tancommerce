import { commitDocument, getStorage, systemContext } from "@tanstack/cms-core/server";
import { z } from "zod";
import { createHash, timingSafeEqual } from "node:crypto";

const variants = new Map([
  ["demo-stoneware-mug-sand", { sku: "DEMO-MUG-SAND", inventory: 6 }],
  ["demo-coffee-dripper-default", { sku: "DEMO-DRIPPER", inventory: 8 }],
  ["demo-linen-towel-default", { sku: "DEMO-TOWEL", inventory: 8 }],
  ["demo-glass-carafe-default", { sku: "DEMO-CARAFE", inventory: 8 }],
]);
const context = systemContext("replenish public demo inventory");
const digest = (value: string) => createHash("sha256").update(value).digest();
const document = z.object({
  sku: z.string(),
  inventory: z.int().nonnegative(),
  _revision: z.int().positive(),
});

export async function resetDemoInventory(): Promise<void> {
  const storage = await getStorage();
  if (storage.name !== "postgres" || storage.transactionMode !== "atomic" || storage.readOnly) {
    throw new Error("Demo inventory reset requires writable atomic Postgres storage.");
  }
  await storage.transaction(async (tx) => {
    const rows = await tx.getDocuments("product_variant", [...variants.keys()]);
    for (const row of rows) {
      const target = variants.get(row.id);
      const parsed = document.safeParse(row.doc);
      if (
        !target ||
        row.deletedAt ||
        row.doc.trackInventory === false ||
        !parsed.success ||
        parsed.data.sku !== target.sku ||
        parsed.data.inventory >= target.inventory
      ) {
        continue;
      }
      await commitDocument(
        "product_variant",
        row.id,
        { ...row.doc, inventory: target.inventory },
        {
          ctx: context,
          actor: "tancommerce-demo-reset",
          expectedRevision: parsed.data._revision,
          expectedPendingVersion: 0,
        },
      );
    }
  });
}

export async function handleDemoInventoryReset(request: Request): Promise<Response> {
  const secret = process.env.TANCOMMERCE_DEMO_RESET_SECRET;
  const stripeKey = process.env.STRIPE_SECRET_KEY ?? "";
  if (!secret || secret.length < 32 || !/^(sk|rk)_test_/.test(stripeKey)) {
    return new Response(null, { status: 404 });
  }
  const received = request.headers.get("authorization") ?? "";
  if (!timingSafeEqual(digest(received), digest(`Bearer ${secret}`))) {
    return new Response(null, { status: 403 });
  }
  await resetDemoInventory();
  return new Response(null, { status: 204 });
}
