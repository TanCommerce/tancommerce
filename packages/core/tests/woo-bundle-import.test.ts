import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCmsApiHandler } from "@tanstack/cms-api/http";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { closeStore, commitDocument, getStorage, systemContext } from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { expect, it } from "vite-plus/test";
import { z } from "zod";
import { createTancommerceDefinition, tancommerce } from "../src/index.ts";
import { productBundlesCms, productBundlesDefinition } from "../../product-bundles/src/index.ts";

it("imports reviewed draft bundles atomically with host authorization and safe retries", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "tancommerce-bundle-import-"));
  const commerce = createTancommerceDefinition({ cart: true });
  const origin = "https://bundle-import.example";
  try {
    defineCms(
      defineCmsDefinition({ collections: [], plugins: [commerce, productBundlesDefinition] }),
      {
        blockTypes: [],
        dataDir,
        storage: createPgliteStorage,
        events: { dispatch: "manual" },
        auth: {
          getUser: ({ request }) =>
            request.headers.get("cookie") === "staff=yes"
              ? { id: "staff", name: "Staff", email: "staff@example.test", role: "admin" }
              : null,
        },
        plugins: [
          tancommerce({ definition: commerce, resolveCartOwner: () => null }),
          productBundlesCms({
            authorizeImport: ({ sourceProductId, productId, bundle }) =>
              bundle.components.every((component) => component.productId === "cup") &&
              ((sourceProductId === 42 && productId === "gift") ||
                (sourceProductId === 43 && productId === "gift-two")),
          }),
        ],
      },
    );
    const ctx = systemContext("seed bundle import fixture");
    await commitDocument(
      "product",
      "gift",
      { title: "Gift", productType: "bundle", published: false },
      { ctx },
    );
    await commitDocument(
      "product",
      "gift-two",
      { title: "Second gift", productType: "bundle", published: false },
      { ctx },
    );
    await commitDocument(
      "product",
      "cup",
      { title: "Cup", productType: "simple", published: true },
      { ctx },
    );
    await commitDocument(
      "product_variant",
      "cup-v",
      {
        product: "cup",
        sku: "cup",
        currency: "USD",
        priceCents: 1000,
        inventory: 10,
        published: true,
      },
      { ctx },
    );
    const row = {
      sourceProductId: 42,
      productId: "gift",
      bundle: {
        currency: "USD",
        baseAmount: 100,
        components: [
          {
            key: "woo-8",
            productId: "cup",
            variantIds: ["cup-v"],
            min: 1,
            max: 2,
            defaultQuantity: 1,
            pricedIndividually: true,
          },
        ],
      },
    };
    async function call(name: string, input: unknown, staff = true) {
      const response = await createCmsApiHandler()(
        new Request(origin + "/api/cms/v1/ops/" + name, {
          method: "POST",
          headers: {
            origin,
            "content-type": "application/json",
            ...(staff ? { cookie: "staff=yes" } : null),
          },
          body: JSON.stringify(input),
        }),
      );
      const raw = await response.json();
      const body = z
        .object({
          result: z
            .object({
              previewToken: z.string(),
              created: z.number(),
              pending: z.number(),
              unchanged: z.number(),
            })
            .optional(),
        })
        .parse(raw);
      return { status: response.status, body };
    }
    const preview = "tancommercePreviewWooBundleImport";
    const apply = "tancommerceImportWooBundles";
    expect([401, 403]).toContain((await call(preview, { rows: [row] }, false)).status);
    expect((await call(preview, { rows: [{ ...row, productId: "other" }] })).status).toBe(403);
    expect((await call(preview, { rows: [row, row] })).status).toBe(400);
    expect(
      (
        await call(preview, {
          rows: [
            {
              ...row,
              bundle: {
                ...row.bundle,
                components: [{ ...row.bundle.components[0], productId: "foreign" }],
              },
            },
          ],
        })
      ).status,
    ).toBe(403);
    const second = { ...row, sourceProductId: 43, productId: "gift-two" };
    const deniedBatch = await call(preview, { rows: [row, { ...second, productId: "other" }] });
    expect(deniedBatch.status).toBe(403);
    const storage = await getStorage();
    expect(await storage.getDocument("product_bundle", "woo-bundle-42")).toBeNull();
    const batchPreview = await call(preview, { rows: [row, second] });
    expect(batchPreview.body.result?.pending).toBe(2);
    const batch = await call(apply, {
      rows: [row, second],
      previewToken: batchPreview.body.result!.previewToken,
    });
    expect(batch.body.result?.created).toBe(2);
    const batchReplay = await call(apply, {
      rows: [row, second],
      previewToken: batchPreview.body.result!.previewToken,
    });
    expect(batchReplay.body.result?.unchanged).toBe(2);
    const checked = await call(preview, { rows: [row] });
    expect(checked.status).toBe(200);
    expect(checked.body.result?.unchanged).toBe(1);
    const previewToken = checked.body.result!.previewToken;
    expect((await call(apply, { rows: [row], previewToken: "a".repeat(64) })).status).toBe(409);
    expect((await call(apply, { rows: [row], previewToken })).body.result?.created).toBe(0);
    expect((await call(apply, { rows: [row], previewToken })).body.result?.unchanged).toBe(1);
    const saved = await storage.getDocument("product_bundle", "woo-bundle-42");
    expect(saved?.doc).toMatchObject({ productId: "gift", published: false, baseAmount: 100 });
    const changed = { ...row, bundle: { ...row.bundle, baseAmount: 200 } };
    const changedPreview = await call(preview, { rows: [changed] });
    expect(changedPreview.status).toBe(409);
    const invalid = {
      ...row,
      bundle: {
        ...row.bundle,
        components: [{ ...row.bundle.components[0], variantIds: ["wrong"] }],
      },
    };
    expect((await call(preview, { rows: [invalid] })).status).toBe(409);
  } finally {
    await closeStore();
    await rm(dataDir, { recursive: true, force: true });
  }
}, 60_000);
