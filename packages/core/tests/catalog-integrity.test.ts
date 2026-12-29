import { commitDocument, getStorage } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { z } from "zod";
import { inspectCatalogIntegrity } from "../src/catalog-integrity.ts";
import { op, staff, viewer } from "./checkout-fixture.ts";

it("reports catalog relationship and SKU problems deterministically without exposing SKU values", () => {
  const result = inspectCatalogIntegrity(
    [
      { id: "variable", doc: { productType: "variable", sku: "DUP", published: true } },
      { id: "draft", doc: { published: false } },
      { id: "empty", doc: { productType: "variable", published: true } },
    ],
    [
      { id: "one", doc: { product: "variable", sku: "DUP", published: true } },
      { id: "two", doc: { product: "draft", sku: " BAD ", published: true } },
      { id: "three", doc: { product: "absent", sku: "", published: false } },
    ],
  );
  expect(result.issueCount).toBe(7);
  expect(result.issues).toEqual(
    expect.arrayContaining([
      { collection: "product", id: "variable", code: "duplicate_sku" },
      { collection: "product", id: "empty", code: "missing_published_variant" },
      { collection: "product_variant", id: "one", code: "duplicate_sku" },
      { collection: "product_variant", id: "two", code: "invalid_sku" },
      { collection: "product_variant", id: "two", code: "unpublished_parent" },
      { collection: "product_variant", id: "three", code: "invalid_sku" },
      { collection: "product_variant", id: "three", code: "missing_parent" },
    ]),
  );
  expect(JSON.stringify(result)).not.toContain("DUP");
});

it("bounds returned issues while preserving the total", () => {
  const variants = Array.from({ length: 600 }, (_, i) => ({ id: String(i), doc: {} }));
  const result = inspectCatalogIntegrity([], variants);
  expect(result.issueCount).toBe(1200);
  expect(result.issues).toHaveLength(1000);
  expect(result.truncated).toBe(true);
});

it("restricts catalog integrity to staff and reads the stored catalog", async () => {
  await commitDocument("product", "integrity-variable", {
    title: "Integrity variable",
    productType: "variable",
    published: true,
  });
  expect((await op("tancommerceGetCatalogIntegrity", { token: viewer })).status).toBe(403);
  const response = await op("tancommerceGetCatalogIntegrity", { token: staff });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    result: {
      schemaVersion: 1,
      issues: expect.arrayContaining([
        { collection: "product", id: "integrity-variable", code: "missing_published_variant" },
      ]),
    },
  });
});

const previewSchema = z.object({ result: z.object({ previewToken: z.hash("sha256") }) });
function previewRepair(token: string, id: string) {
  return op("tancommercePreviewOrphanVariantUnpublish", {
    token,
    method: "POST",
    input: { variantIds: [id] },
  });
}
function applyRepair(token: string, id: string, previewToken: string) {
  return op("tancommerceUnpublishOrphanVariants", {
    token,
    method: "POST",
    input: { variantIds: [id], previewToken },
  });
}
async function readPreviewToken(id: string) {
  const response = await previewRepair(staff, id);
  expect(response.status).toBe(200);
  return previewSchema.parse(await response.json()).result.previewToken;
}

it("previews and safely unpublishes only selected variants with unavailable parents", async () => {
  await commitDocument("product", "repair-parent", { title: "Draft parent", published: false });
  await commitDocument("product_variant", "repair-variant", {
    product: "repair-parent",
    sku: "REPAIR-ONE",
    currency: "USD",
    priceCents: 100,
    published: true,
  });
  expect((await previewRepair(viewer, "repair-variant")).status).toBe(403);
  const token = await readPreviewToken("repair-variant");
  expect((await applyRepair(viewer, "repair-variant", token)).status).toBe(403);
  expect((await applyRepair(staff, "repair-variant", "0".repeat(64))).status).toBe(409);
  const applied = await applyRepair(staff, "repair-variant", token);
  expect(applied.status).toBe(200);
  expect(await applied.json()).toMatchObject({ result: { unpublished: 1 } });
  const storage = await getStorage();
  const stored = await storage.getDocument("product_variant", "repair-variant");
  expect(stored?.doc).toMatchObject({
    published: false,
    priceCents: 100,
    product: "repair-parent",
  });
  expect(await storage.getPendingFor("product_variant", "repair-variant")).toBeNull();
  expect((await applyRepair(staff, "repair-variant", token)).status).toBe(409);
});

it("rejects a repair when the parent becomes published after preview", async () => {
  await commitDocument("product", "changed-parent", { title: "Draft parent", published: false });
  await commitDocument("product_variant", "changed-variant", {
    product: "changed-parent",
    sku: "REPAIR-TWO",
    currency: "USD",
    priceCents: 100,
    published: true,
  });
  const token = await readPreviewToken("changed-variant");
  await commitDocument("product", "changed-parent", { title: "Published parent", published: true });
  expect((await applyRepair(staff, "changed-variant", token)).status).toBe(409);
});

it("rejects changed variants and serializes concurrent repair attempts", async () => {
  await commitDocument("product", "concurrent-parent", { title: "Draft", published: false });
  const variant = {
    product: "concurrent-parent",
    sku: "REPAIR-THREE",
    currency: "USD",
    priceCents: 100,
    published: true,
  };
  const id = "concurrent-variant";
  await commitDocument("product_variant", id, variant);
  const oldToken = await readPreviewToken(id);
  await commitDocument("product_variant", id, { ...variant, priceCents: 200 });
  expect((await applyRepair(staff, id, oldToken)).status).toBe(409);
  const token = await readPreviewToken(id);
  const responses = await Promise.all([
    applyRepair(staff, id, token),
    applyRepair(staff, id, token),
  ]);
  expect(responses.map(({ status }) => status).sort((a, b) => a - b)).toEqual([200, 409]);
});
