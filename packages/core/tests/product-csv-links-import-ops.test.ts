import { commitDocument, getStorage } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { op, staff } from "./checkout-fixture.ts";

it("imports ordered linked SKUs atomically, including forward references and explicit clears", async () => {
  const headers =
    "Type,SKU,Name,Published,Regular price,TanCommerce currency,Upsells,Cross-sells\n";
  const csv =
    headers +
    'simple,LINK-SOURCE,Source,1,10,USD,"LINK-B, LINK-A",LINK-A\n' +
    "simple,LINK-A,First,1,10,USD,,\n" +
    "simple,LINK-B,Second,1,10,USD,,\n";
  const preview = await op("tancommercePreviewProductsCsvImport", {
    token: staff,
    method: "POST",
    input: { csv },
  });
  expect(await preview.json()).toMatchObject({ result: { status: "ready", count: 3 } });
  const imported = await op("tancommerceImportProductsCsv", {
    token: staff,
    method: "POST",
    input: { csv },
  });
  expect(imported.status, await imported.clone().text()).toBe(200);
  expect(await imported.json()).toMatchObject({ result: { status: "imported", imported: 3 } });
  const storage = await getStorage();
  async function products() {
    return (await storage.queryDocuments({ collections: ["product"], publishedOnly: false })).items;
  }
  const rows = await products();
  const source = rows.find((row) => row.doc.title === "Source");
  const first = rows.find((row) => row.doc.title === "First");
  const second = rows.find((row) => row.doc.title === "Second");
  expect(source?.doc).toMatchObject({ upsells: [second?.id, first?.id], crossSells: [first?.id] });
  const variants = (
    await storage.queryDocuments({ collections: ["product_variant"], publishedOnly: false })
  ).items;
  const sourceVariant = variants.find((row) => row.doc.product === source?.id);
  const exported = await op("tancommerceExportProductsCsv", { token: staff });
  expect(await exported.json()).toMatchObject({
    result: {
      bindings: expect.arrayContaining([
        { productId: source?.id, variantId: sourceVariant?.id, sku: "LINK-SOURCE" },
      ]),
    },
  });

  const warningCsv =
    headers + 'simple,LINK-SOURCE,Source updated,1,10,USD,"LINK-A, MISSING",LINK-B\n';
  const warning = expect.objectContaining({
    row: 2,
    field: "Upsells",
    message: expect.stringContaining("MISSING"),
  });
  const warningPreview = await op("tancommercePreviewProductsCsvImport", {
    token: staff,
    method: "POST",
    input: { csv: warningCsv, updateExisting: true },
  });
  expect(await warningPreview.json()).toMatchObject({
    result: { status: "ready", errors: [], warnings: [warning] },
  });
  expect((await products()).find((row) => row.id === source?.id)?.doc.title).toBe("Source");
  const warnedImport = await op("tancommerceImportProductsCsv", {
    token: staff,
    method: "POST",
    input: { csv: warningCsv, updateExisting: true },
  });
  expect(await warnedImport.json()).toMatchObject({
    result: { status: "imported", updated: 1, errors: [], warnings: [warning] },
  });
  expect((await products()).find((row) => row.id === source?.id)?.doc).toMatchObject({
    title: "Source updated",
    upsells: [second?.id, first?.id],
    crossSells: [second?.id],
  });

  const newWarning = await op("tancommerceImportProductsCsv", {
    token: staff,
    method: "POST",
    input: { csv: headers + "simple,LINK-NEW,New product,1,10,USD,MISSING,\n" },
  });
  expect(await newWarning.json()).toMatchObject({
    result: { status: "imported", imported: 1, warnings: [warning] },
  });
  expect((await products()).some((row) => row.doc.title === "New product")).toBe(true);
  await commitDocument("product", "link-variable-target", {
    title: "Variable target",
    productType: "variable",
    published: true,
  });
  await commitDocument("product_variant", "link-variable-target-v", {
    product: "link-variable-target",
    sku: "LINK-VARIABLE",
    currency: "USD",
    priceCents: 100,
    published: true,
  });
  const nonSimple = await op("tancommercePreviewProductsCsvImport", {
    token: staff,
    method: "POST",
    input: { csv: headers + "simple,LINK-UNWRITTEN,Unwritten,1,10,USD,,LINK-VARIABLE\n" },
  });
  expect(await nonSimple.json()).toMatchObject({
    result: { status: "invalid", errors: [expect.objectContaining({ field: "Cross-sells" })] },
  });

  await commitDocument("product", "duplicate-target", {
    title: "Duplicate target",
    productType: "simple",
    published: true,
  });
  await expect(
    commitDocument("product_variant", "duplicate-target-v", {
      product: "duplicate-target",
      sku: "LINK-A",
      currency: "USD",
      priceCents: 100,
      published: true,
    }),
  ).rejects.toThrow(/SKU must be unique/);

  const clear = await op("tancommerceImportProductsCsv", {
    token: staff,
    method: "POST",
    input: {
      updateExisting: true,
      csv:
        "Type,SKU,Name,Published,Regular price,TanCommerce currency,Upsells\n" +
        "simple,LINK-SOURCE,Source,1,10,USD,\n",
    },
  });
  expect(clear.status, await clear.clone().text()).toBe(200);
  expect((await products()).find((row) => row.id === source?.id)?.doc).toMatchObject({
    upsells: [],
    crossSells: [second?.id],
  });
}, 30_000);

it("links simple products to published variable parents by parent SKU only", async () => {
  await commitDocument("product", "variable-parent", {
    title: "Variable",
    sku: "PARENT-SKU",
    productType: "variable",
    published: true,
  });
  await commitDocument("product_variant", "variable-child", {
    product: "variable-parent",
    sku: "CHILD-SKU",
    currency: "USD",
    priceCents: 100,
    published: true,
  });
  const headers =
    "Type,SKU,Name,Published,Regular price,TanCommerce currency,Upsells,Cross-sells\n";
  const request = (sku: string) => ({
    token: staff,
    method: "POST" as const,
    input: { csv: headers + `simple,SOURCE,Source,1,10,USD,${sku},PARENT-SKU\n` },
  });
  const invalid = await op("tancommercePreviewProductsCsvImport", request("CHILD-SKU"));
  expect(await invalid.json()).toMatchObject({ result: { status: "invalid" } });
  const applied = await op("tancommerceImportProductsCsv", request("PARENT-SKU"));
  expect(applied.status, await applied.clone().text()).toBe(200);
  const rows = (
    await (await getStorage()).queryDocuments({ collections: ["product"], publishedOnly: false })
  ).items;
  expect(rows.find((row) => row.doc.title === "Source")?.doc).toMatchObject({
    upsells: ["variable-parent"],
    crossSells: ["variable-parent"],
  });
  const exported = await op("tancommerceExportProductsCsv", { token: staff });
  expect(exported.status, await exported.clone().text()).toBe(200);
  expect(await exported.json()).toMatchObject({
    result: { csv: expect.stringContaining("PARENT-SKU"), omissions: [] },
  });
});
