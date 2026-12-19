import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { closeStore, commitDocument, getAs, publicContext } from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { afterEach, expect, it } from "vite-plus/test";
import { readCatalogProductReviews } from "../src/catalog.ts";
import { createTancommerceDefinition, tancommerce } from "../src/index.ts";

let dataDir: string | undefined;

async function setupReviewCatalog() {
  dataDir = await mkdtemp(join(tmpdir(), "tancommerce-product-reviews-"));
  const definition = createTancommerceDefinition();
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    dataDir,
    storage: createPgliteStorage,
    plugins: [tancommerce({ definition })],
  });
  await commitDocument("product", "mug", { title: "Mug", published: true });
  await commitDocument("product", "plate", { title: "Plate", published: true });
  await commitDocument("product", "draft-mug", { title: "Draft mug", published: false });
}

function commitReview(
  id: string,
  product: string,
  values: {
    status?: "approved" | "pending" | "rejected";
    published?: boolean;
    rating?: number;
    submittedAt?: string;
  } = {},
) {
  const status = values.status ?? "approved";
  return commitDocument("review", id, {
    product,
    title: `Title ${id}`,
    body: `Review body ${id}`,
    rating: 5,
    status,
    verifiedBuyer: true,
    authorKey: `private-shopper-${id}`,
    submittedAt: "2026-12-18T10:00:00.000Z",
    published: status === "approved",
    ...values,
  });
}

afterEach(async () => {
  await closeStore();
  if (dataDir) {
    await rm(dataDir, { recursive: true, force: true });
    dataDir = undefined;
  }
});

it("returns only approved published review fields for a published product", async () => {
  await setupReviewCatalog();
  await commitReview("newest", "mug", { submittedAt: "2026-12-18T10:03:00.000Z" });
  await commitReview("middle", "mug", { submittedAt: "2026-12-18T10:02:00.000Z" });
  await commitReview("oldest", "mug", { submittedAt: "2026-12-18T10:01:00.000Z" });
  await commitReview("pending", "mug", { status: "pending" });
  await commitReview("rejected", "mug", { status: "rejected" });
  await commitReview("unpublished", "mug", { published: false });
  await commitReview("other-product", "plate");

  const first = await readCatalogProductReviews("mug", { page: 1, pageSize: 2 });
  expect(first).toMatchObject({ total: 3, page: 1, pageSize: 2, pageCount: 2 });
  expect(first.items.map(({ id }) => id)).toEqual(["newest", "middle"]);
  expect(first.items[0]).toEqual({
    id: "newest",
    title: "Title newest",
    body: "Review body newest",
    rating: 5,
    verifiedBuyer: true,
    submittedAt: "2026-12-18T10:03:00.000Z",
  });
  for (const review of first.items) {
    expect(review).not.toHaveProperty("product");
    expect(review).not.toHaveProperty("status");
    expect(review).not.toHaveProperty("published");
    expect(review).not.toHaveProperty("authorKey");
  }
  await expect(readCatalogProductReviews("mug", { page: 2, pageSize: 2 })).resolves.toMatchObject({
    total: 3,
    items: [{ id: "oldest" }],
  });
  await expect(readCatalogProductReviews("draft-mug")).resolves.toMatchObject({
    total: 0,
    items: [],
  });
  await expect(readCatalogProductReviews("missing-product")).resolves.toMatchObject({
    total: 0,
    items: [],
  });
  const genericPublicReview = await getAs(publicContext(), {
    collection: "review",
    id: "newest",
    populate: false,
  });
  expect(genericPublicReview).toMatchObject({ id: "newest", doc: { published: true } });
  expect(genericPublicReview?.doc).not.toHaveProperty("body");
  expect(genericPublicReview?.doc).not.toHaveProperty("authorKey");
}, 30_000);

it("rejects unsafe review pagination and reports an empty page beyond the last review", async () => {
  await setupReviewCatalog();
  await commitReview("only-review", "mug");
  await expect(readCatalogProductReviews("mug", { page: 0 })).rejects.toThrow(RangeError);
  await expect(readCatalogProductReviews("mug", { pageSize: 101 })).rejects.toThrow(RangeError);
  await expect(
    readCatalogProductReviews("mug", { page: Number.MAX_SAFE_INTEGER, pageSize: 100 }),
  ).rejects.toThrow(RangeError);
  await expect(readCatalogProductReviews("mug", { page: 2 })).resolves.toMatchObject({
    total: 1,
    page: 2,
    pageCount: 1,
    items: [],
  });
}, 30_000);
