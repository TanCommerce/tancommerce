import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { closeStore, commitDocument } from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { expect, it } from "vite-plus/test";
import { browseCatalog } from "../src/catalog.ts";
import { createTancommerceDefinition, tancommerce } from "../src/index.ts";

it("orders published products by recorded quantities before pagination without returning private orders", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "tancommerce-popularity-"));
  try {
    const definition = createTancommerceDefinition({ cart: true });
    defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
      blockTypes: [],
      dataDir,
      storage: createPgliteStorage,
      plugins: [tancommerce({ definition, resolveCartOwner: () => null })],
    });
    for (const id of ["a", "b", "c", "hidden"]) {
      await commitDocument("product", id, { title: id, published: id !== "hidden" });
      await commitDocument("product_variant", `${id}-v`, {
        product: id,
        sku: id,
        currency: "USD",
        priceCents: 100,
        inventory: 10,
        published: true,
      });
    }
    for (const [id, status, lines] of [
      [
        "one",
        "processing",
        [
          { variantId: "a-v", quantity: 2 },
          { variantId: "b-v", quantity: 4 },
        ],
      ],
      [
        "two",
        "refunded",
        [
          { variantId: "a-v", quantity: 2 },
          { variantId: "hidden-v", quantity: 20 },
        ],
      ],
      ["three", "cancelled", [{ variantId: "c-v", quantity: 100 }]],
      ["four", "pending", [{ variantId: "c-v", quantity: 100 }]],
    ] as const) {
      await commitDocument("order", id, {
        orderNumber: id,
        checkoutAttemptId: id,
        amount: 100,
        currency: "USD",
        status,
        paymentStatus: "paid",
        customerEmail: "private@example.test",
        items: lines,
        published: false,
      });
    }
    const first = await browseCatalog({ page: 1, pageSize: 2, order: "popularity" });
    const second = await browseCatalog({ page: 2, pageSize: 2, order: "popularity" });
    expect(first.items.map(({ id }) => id)).toEqual(["b", "a"]);
    expect(second.items.map(({ id }) => id)).toEqual(["c"]);
    expect(JSON.stringify(first)).not.toContain("private@example.test");
    expect(first.total).toBe(3);
  } finally {
    await closeStore();
    await rm(dataDir, { recursive: true, force: true });
  }
}, 30_000);
