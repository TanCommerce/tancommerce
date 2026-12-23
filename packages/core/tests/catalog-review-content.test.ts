import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import {
  accessContext,
  closeStore,
  commitDocument,
  getAs,
  getStorage,
  publicContext,
  saveAs,
} from "@tanstack/cms-core/server";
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
    status?: "approved" | "pending" | "rejected" | "spam";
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
  await commitReview("spam", "mug", { status: "spam" });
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

it("publishes staff replies only with approved reviews and protects writes", async () => {
  await setupReviewCatalog();
  await commitReview("approved", "mug");
  await commitReview("pending", "mug", { status: "pending" });
  const staff = accessContext({
    mode: "edit",
    session: {
      isAuthenticated: true,
      isAdmin: false,
      role: "editor",
      user: { id: "review-editor" },
      permissions: ["content.read", "content.write", "content.publish"],
    },
  });
  await saveAs(staff, {
    collection: "review",
    id: "approved",
    doc: { merchantReply: "  Thank you for your feedback.  " },
    publish: true,
  });
  await commitDocument("review", "pending", {
    product: "mug",
    body: "Pending review",
    status: "pending",
    merchantReply: "Private draft reply",
    published: false,
  });
  await expect(
    saveAs(publicContext(), {
      collection: "review",
      id: "approved",
      doc: { merchantReply: "Forged reply" },
    }),
  ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  await expect(
    saveAs(staff, {
      collection: "review",
      id: "approved",
      doc: { merchantReply: "x".repeat(10_001) },
      publish: true,
    }),
  ).rejects.toThrow();
  const page = await readCatalogProductReviews("mug");
  expect(page.total).toBe(1);
  expect(page.items[0]).toMatchObject({
    id: "approved",
    merchantReply: "Thank you for your feedback.",
  });
  const generic = await getAs(publicContext(), { collection: "review", id: "approved" });
  expect(generic?.doc).not.toHaveProperty("merchantReply");
}, 30_000);

it("requires spam reviews to be unpublished until staff approve them", async () => {
  await setupReviewCatalog();
  await expect(
    commitReview("invalid-spam", "mug", { status: "spam", published: true }),
  ).rejects.toThrow("Only approved reviews can be published");
  await commitReview("moderated", "mug", { status: "spam" });
  await expect(readCatalogProductReviews("mug")).resolves.toMatchObject({ total: 0, items: [] });
  const stored = await (await getStorage()).getDocument("review", "moderated");
  if (!stored) {
    throw new Error("The moderated review was not stored.");
  }
  await commitDocument(
    "review",
    "moderated",
    { ...stored.doc, status: "approved", published: true },
    { expectedRevision: Number(stored.doc._revision), expectedPendingVersion: 0 },
  );
  await expect(readCatalogProductReviews("mug")).resolves.toMatchObject({
    total: 1,
    items: [{ id: "moderated" }],
  });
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
