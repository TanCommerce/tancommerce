import { expect, it } from "vite-plus/test";
import type { CmsOpContext } from "@tanstack/cms-core";
import { commitDocument, publicContext } from "@tanstack/cms-core/server";
import type { IndexedDocumentRecord, StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { stockReportOps, stockReportPage } from "../src/stock-report.ts";
import { op, staff, viewer, writeVariant } from "./checkout-fixture.ts";

it("reports published tracked variants in the configured low-stock range", async () => {
  await writeVariant("stock-report-low", { product: "mug", inventory: 2 });
  await writeVariant("stock-report-out", {
    product: "mug",
    inventory: 0,
    backorders: "allow",
  });
  await writeVariant("stock-report-untracked", {
    product: "mug",
    inventory: 50,
    trackInventory: false,
  });
  await writeVariant("stock-report-draft", { product: "mug", inventory: 1, published: false });
  await commitDocument("product", "stock-report-draft-product", {
    title: "Draft report product",
    published: false,
  });
  await writeVariant("stock-report-draft-parent", {
    product: "stock-report-draft-product",
    inventory: 1,
  });

  const response = await op("tancommerceGetStockReport", {
    token: staff,
    input: { filter: "low" },
  });

  expect(response.status, await response.clone().text()).toBe(200);
  expect(await response.json()).toEqual({
    result: {
      filter: "low",
      lowStockThreshold: 2,
      outOfStockThreshold: 0,
      items: [
        {
          variantId: "stock-report-low",
          productId: "mug",
          productTitle: "Mug",
          sku: "STOCK-REPORT-LOW",
          quantity: 2,
          stockStatus: "in_stock",
        },
      ],
      nextCursor: null,
    },
  });
});

it("denies stock reports to anonymous and read-only non-staff sessions", async () => {
  await writeVariant("stock-report-private", { product: "mug", inventory: 4 });

  expect((await op("tancommerceGetStockReport", { input: { filter: "all" } })).status).toBe(403);
  expect(
    (await op("tancommerceGetStockReport", { token: viewer, input: { filter: "all" } })).status,
  ).toBe(403);
});

it("denies agent, API-key and collection-scoped sessions before querying inventory", async () => {
  const operation = stockReportOps()[0];
  const base: CmsOpContext = {
    actor: "api",
    request: new Request("https://store.example.test/api/cms/v1/ops/tancommerceGetStockReport"),
    access: publicContext(),
    session: {
      isAuthenticated: true,
      isAdmin: true,
      role: "admin",
      user: { id: "staff-1" },
      permissions: ["content.read"],
    },
  };

  for (const denied of [
    { ...base, actor: "mcp" },
    { ...base, session: { ...base.session, agent: "review-agent" } },
    { ...base, session: { ...base.session, scope: { apiKeyId: "cms-key" } } },
    { ...base, session: { ...base.session, scope: { collections: ["product"] } } },
  ]) {
    await expect(operation.run({ filter: "all" }, denied)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  }
});

it("uses merchant stock thresholds and reports backorder availability separately", async () => {
  await writeVariant("stock-report-threshold-low", { product: "mug", inventory: 3 });
  await writeVariant("stock-report-threshold-out", {
    product: "mug",
    inventory: 1,
    backorders: "allow",
  });
  const saved = await op("tancommerceSaveStockAlertSettings", {
    token: staff,
    method: "POST",
    input: {
      enabled: false,
      lowStockThreshold: 4,
      noStockEnabled: false,
      outOfStockThreshold: 1,
      backorderEnabled: true,
      recipients: [],
      expectedRevision: 0,
    },
  });
  expect(saved.status, await saved.clone().text()).toBe(200);

  const low = await op("tancommerceGetStockReport", {
    token: staff,
    input: { filter: "low", search: "stock-report-threshold" },
  });
  const out = await op("tancommerceGetStockReport", {
    token: staff,
    input: { filter: "out", search: "stock-report-threshold" },
  });

  expect(await low.json()).toEqual({
    result: {
      filter: "low",
      lowStockThreshold: 4,
      outOfStockThreshold: 1,
      items: [
        {
          variantId: "stock-report-threshold-low",
          productId: "mug",
          productTitle: "Mug",
          sku: "STOCK-REPORT-THRESHOLD-LOW",
          quantity: 3,
          stockStatus: "in_stock",
        },
      ],
      nextCursor: null,
    },
  });
  expect(await out.json()).toEqual({
    result: {
      filter: "out",
      lowStockThreshold: 4,
      outOfStockThreshold: 1,
      items: [
        {
          variantId: "stock-report-threshold-out",
          productId: "mug",
          productTitle: "Mug",
          sku: "STOCK-REPORT-THRESHOLD-OUT",
          quantity: 1,
          stockStatus: "in_stock",
        },
      ],
      nextCursor: null,
    },
  });
});

it("searches and paginates stock rows without exposing unpublished products", async () => {
  await commitDocument("product", "stock-report-page-parent", {
    title: "Pager product",
    published: true,
  });
  await writeVariant("stock-report-page-a", {
    product: "stock-report-page-parent",
    inventory: 8,
  });
  await writeVariant("stock-report-page-b", {
    product: "stock-report-page-parent",
    inventory: 6,
  });

  const first = await op("tancommerceGetStockReport", {
    token: staff,
    input: { filter: "all", search: "Pager product", limit: 1 },
  });
  const firstBody = z
    .object({
      result: z.object({
        items: z.array(z.object({ variantId: z.string() })),
        nextCursor: z.string().nullable(),
      }),
    })
    .parse(await first.json());
  expect(first.status).toBe(200);
  expect(firstBody.result.items.map(({ variantId }) => variantId)).toEqual(["stock-report-page-a"]);
  expect(firstBody.result.nextCursor).not.toBeNull();

  const second = await op("tancommerceGetStockReport", {
    token: staff,
    input: {
      filter: "all",
      search: "Pager product",
      limit: 1,
      cursor: firstBody.result.nextCursor ?? undefined,
    },
  });
  expect(second.status).toBe(200);
  expect(await second.json()).toMatchObject({
    result: { items: [{ variantId: "stock-report-page-b" }], nextCursor: null },
  });
});

it("lists the most-stocked published variants in descending quantity order", async () => {
  await commitDocument("product", "stock-report-ranked-parent", {
    title: "Ranked report product",
    published: true,
  });
  await writeVariant("stock-report-ranked-low", {
    product: "stock-report-ranked-parent",
    inventory: 3,
  });
  await writeVariant("stock-report-ranked-high", {
    product: "stock-report-ranked-parent",
    inventory: 9,
  });
  await writeVariant("stock-report-ranked-middle", {
    product: "stock-report-ranked-parent",
    inventory: 6,
  });
  await writeVariant("stock-report-ranked-at-threshold", {
    product: "stock-report-ranked-parent",
    inventory: 2,
  });
  await writeVariant("stock-report-ranked-out", {
    product: "stock-report-ranked-parent",
    inventory: 0,
  });

  const response = await op("tancommerceGetStockReport", {
    token: staff,
    input: { filter: "most-stocked", search: "Ranked report product", limit: 2 },
  });

  expect(response.status, await response.clone().text()).toBe(200);
  const body = z
    .object({
      result: z.object({
        items: z.array(z.object({ variantId: z.string(), quantity: z.number() })),
        nextCursor: z.string().nullable(),
      }),
    })
    .parse(await response.json());
  expect(body.result.items).toEqual([
    expect.objectContaining({ variantId: "stock-report-ranked-high", quantity: 9 }),
    expect.objectContaining({ variantId: "stock-report-ranked-middle", quantity: 6 }),
  ]);
  expect(body.result.nextCursor).not.toBeNull();

  const nextPage = await op("tancommerceGetStockReport", {
    token: staff,
    input: {
      filter: "most-stocked",
      search: "Ranked report product",
      limit: 2,
      cursor: body.result.nextCursor ?? undefined,
    },
  });
  expect(await nextPage.json()).toMatchObject({
    result: {
      items: [{ variantId: "stock-report-ranked-low", quantity: 3 }],
      nextCursor: null,
    },
  });
});

it("rejects malformed stock report filters, cursors and page sizes", async () => {
  for (const input of [
    { filter: "unknown" },
    { filter: "all", cursor: "-1" },
    { filter: "all", limit: 51 },
  ]) {
    const response = await op("tancommerceGetStockReport", {
      token: staff,
      input,
    });
    expect(response.status).toBe(400);
  }
});

it("fails closed when a published tracked variant has malformed inventory", async () => {
  const malformedVariant: IndexedDocumentRecord = {
    collection: "product_variant",
    id: "stock-report-malformed",
    doc: { product: "mug", sku: "MALFORMED-STOCK", trackInventory: true, inventory: -1 },
    updatedAt: "2026-12-20T00:00:00.000Z",
    published: true,
    locale: "en",
    slug: null,
    title: "MALFORMED-STOCK",
    publishAt: null,
    unpublishAt: null,
    deletedAt: null,
  };
  const storage = {
    queryDocuments: async () => ({ items: [malformedVariant], total: 1 }),
    getDocuments: async () => [],
  } as Pick<StorageOps, "getDocuments" | "queryDocuments">;

  await expect(
    stockReportPage({
      storage,
      filter: "all",
      limit: 20,
      lowStockThreshold: 2,
      outOfStockThreshold: 0,
    }),
  ).rejects.toMatchObject({
    code: "INTERNAL",
    message: "Published stock report data is invalid.",
  });
});

it("uses product and variant overrides consistently across stock report filters", async () => {
  await commitDocument("product", "stock-override-product", {
    title: "Override product",
    published: true,
    lowStockAmountOverride: { enabled: true, amount: 8 },
  });
  await writeVariant("override-inherited", { product: "stock-override-product", inventory: 6 });
  await writeVariant("override-variant-low", {
    product: "stock-override-product",
    inventory: 10,
    lowStockAmountOverrideEnabled: true,
    lowStockAmount: 12,
  });
  await writeVariant("override-variant-healthy", {
    product: "stock-override-product",
    inventory: 1,
    lowStockAmountOverrideEnabled: true,
    lowStockAmount: 0,
  });
  await writeVariant("override-variant-out", {
    product: "stock-override-product",
    inventory: 0,
    lowStockAmountOverrideEnabled: true,
    lowStockAmount: 0,
  });
  const low = await op("tancommerceGetStockReport", {
    token: staff,
    input: { filter: "low", search: "Override product", limit: 1 },
  });
  expect(low.status).toBe(200);
  const result = z
    .object({
      result: z.object({
        items: z.array(z.object({ variantId: z.string(), lowStockThreshold: z.number() })),
        nextCursor: z.string(),
      }),
    })
    .parse(await low.json()).result;
  expect(result.items).toEqual([{ variantId: "override-inherited", lowStockThreshold: 8 }]);
  const next = await op("tancommerceGetStockReport", {
    token: staff,
    input: { filter: "low", search: "Override product", cursor: result.nextCursor },
  });
  expect(await next.json()).toMatchObject({
    result: { items: [{ variantId: "override-variant-low", lowStockThreshold: 12 }] },
  });
  const healthy = await op("tancommerceGetStockReport", {
    token: staff,
    input: { filter: "most-stocked", search: "Override product" },
  });
  expect(await healthy.json()).toMatchObject({
    result: { items: [{ variantId: "override-variant-healthy", lowStockThreshold: 0 }] },
  });
  const out = await op("tancommerceGetStockReport", {
    token: staff,
    input: { filter: "out", search: "Override product" },
  });
  expect(await out.json()).toMatchObject({
    result: { items: [{ variantId: "override-variant-out" }] },
  });
});
