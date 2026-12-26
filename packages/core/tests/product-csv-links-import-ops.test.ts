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

  const invalid = await op("tancommerceImportProductsCsv", {
    token: staff,
    method: "POST",
    input: { csv: headers + "simple,LINK-NEW,Unwritten,1,10,USD,MISSING,\n" },
  });
  expect(await invalid.json()).toMatchObject({
    result: {
      status: "invalid",
      imported: 0,
      errors: [expect.objectContaining({ field: "Upsells" })],
    },
  });
  expect((await products()).some((row) => row.doc.title === "Unwritten")).toBe(false);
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
    input: { csv: headers + "simple,LINK-NEW,Unwritten,1,10,USD,,LINK-VARIABLE\n" },
  });
  expect(await nonSimple.json()).toMatchObject({
    result: { status: "invalid", errors: [expect.objectContaining({ field: "Cross-sells" })] },
  });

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
    crossSells: [first?.id],
  });
}, 30_000);
