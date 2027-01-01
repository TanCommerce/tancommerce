import { commitDocument, getStorage } from "@tanstack/cms-core/server";
import { expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import { op, staff, viewer } from "./checkout-fixture.ts";

const exportResultSchema = z.object({
  result: z.object({
    csv: z.string(),
    count: z.number().int().nonnegative(),
    unsupported: z.array(
      z.object({ productId: z.string(), productType: z.string(), reason: z.string() }),
    ),
    omissions: z.array(z.object({ productId: z.string(), field: z.string(), reason: z.string() })),
    limitations: z.array(z.string()),
  }),
});

it("exports representable simple products and reports skipped or omitted product data", async () => {
  await commitDocument("product_category", "drinkware", {
    name: "Drinkware",
    slug: "drinkware",
    published: true,
  });
  await commitDocument("product_category", "travel-mugs", {
    name: "Travel mugs",
    slug: "travel-mugs",
    parent: "drinkware",
    published: true,
  });
  await commitDocument("product_tag", "gift", { name: "Gift", slug: "gift", published: true });
  await commitDocument("shipping_class", "parcel", {
    name: "Light parcel",
    slug: "light-parcel",
    published: true,
  });
  await commitDocument("product", "csv-mug", {
    title: "CSV mug",
    description: "Blue glaze",
    mpn: "0012345000",
    productType: "simple",
    categories: ["travel-mugs"],
    tags: ["gift"],
    image: "host-private-media-id",
    shippingClass: "parcel",
    soldIndividually: true,
    costCents: 2500,
    published: true,
  });
  await commitDocument("product_variant", "csv-mug-variant", {
    product: "csv-mug",
    sku: "MUG-CSV-1",
    currency: "USD",
    priceCents: 2300,
    salePriceEnabled: true,
    salePriceCents: "1999",
    saleStartsOn: "2026-12-01",
    saleEndsOn: "2026-12-31",
    costOverrideEnabled: true,
    costCents: 2650,
    inventory: 4,
    isActive: true,
    trackInventory: true,
    backorders: "notify",
    weight: "0.42",
    published: true,
  });
  await commitDocument("product", "csv-variable", {
    title: "CSV variable product",
    productType: "variable",
    published: true,
  });
  await commitDocument("product_variant", "csv-variable-variant", {
    product: "csv-variable",
    sku: "VARIABLE-1",
    currency: "USD",
    priceCents: 1000,
    inventory: 1,
    isActive: true,
    published: true,
  });
  await commitDocument("product", "csv-product-with-draft-variant", {
    title: "Published product with draft variant",
    productType: "simple",
    published: true,
  });
  await commitDocument("product_variant", "csv-draft-variant", {
    product: "csv-product-with-draft-variant",
    sku: "DRAFT-VARIANT",
    currency: "USD",
    priceCents: 1000,
    inventory: 1,
    isActive: true,
    published: false,
  });

  const response = await op("tancommerceExportProductsCsv", { token: staff });
  expect(response.status, await response.clone().text()).toBe(200);
  const result = exportResultSchema.parse(await response.json()).result;
  expect(result.csv).toContain("TanCommerce currency");
  expect(result.csv).toContain("Weight (lbs)");
  expect(result.csv).toContain("MUG-CSV-1");
  expect(result.csv).toContain(",0012345000,CSV mug,");
  expect(result.csv).toContain("Drinkware > Travel mugs");
  expect(result.csv).toContain("23.00");
  expect(result.csv).toContain("19.99");
  expect(result.csv).toContain("26.50");
  expect(result.csv).not.toContain("host-private-media-id");
  expect(result.count).toBeGreaterThanOrEqual(1);
  expect(result.unsupported).toContainEqual(
    expect.objectContaining({
      productId: "csv-variable",
      productType: "variable",
      reason: expect.stringContaining("only supports simple products"),
    }),
  );
  expect(result.unsupported).toContainEqual(
    expect.objectContaining({
      productId: "csv-product-with-draft-variant",
      reason: expect.stringContaining("unpublished variant"),
    }),
  );
  expect(result.omissions).toContainEqual(
    expect.objectContaining({ productId: "csv-mug", field: "Images" }),
  );
  expect(result.limitations).toContainEqual(expect.stringContaining("matches by SKU"));
});

it("requires staff content-read access for product CSV export", async () => {
  for (const token of [undefined, viewer]) {
    const response = await op("tancommerceExportProductsCsv", { token });
    expect(response.status, await response.clone().text()).not.toBe(200);
  }
});

it("does not export an MPN that could be interpreted as a spreadsheet formula", async () => {
  await commitDocument("product", "csv-formula-mpn", {
    title: "Formula MPN",
    productType: "simple",
    mpn: "=HYPERLINK(1)",
    published: true,
  });
  await commitDocument("product_variant", "csv-formula-mpn-variant", {
    product: "csv-formula-mpn",
    sku: "FORMULA-MPN",
    currency: "USD",
    priceCents: 1000,
    published: true,
  });

  const response = await op("tancommerceExportProductsCsv", { token: staff });
  expect(response.status, await response.clone().text()).toBe(409);
  expect(await response.text()).not.toContain("=HYPERLINK(1)");
});

it("previews, imports, skips duplicate SKUs by default, and updates a matching simple product by SKU", async () => {
  const csv =
    "ID,Type,SKU,Name,Published,Regular price,Cost of goods,TanCommerce currency,Categories,Tags,Stock,In stock?,Backorders allowed?,MPN\n" +
    "942,simple,IMPORT-1,Imported mug,1,24.50,5.25,USD,Cups,gift,5,1,notify,0000987600\n";
  const preview = await op("tancommercePreviewProductsCsvImport", {
    token: staff,
    method: "POST",
    input: { csv },
  });
  expect(preview.status, await preview.clone().text()).toBe(200);
  expect(await preview.json()).toMatchObject({
    result: { status: "ready", count: 1, existing: 0, errors: [] },
  });

  const imported = await op("tancommerceImportProductsCsv", {
    token: staff,
    method: "POST",
    input: { csv },
  });
  expect(imported.status, await imported.clone().text()).toBe(200);
  expect(await imported.json()).toMatchObject({
    result: { status: "imported", imported: 1, updated: 0, skipped: 0, errors: [] },
  });

  let storage = await getStorage();
  let products = (await storage.queryDocuments({ collections: ["product"], publishedOnly: false }))
    .items;
  let variants = (
    await storage.queryDocuments({ collections: ["product_variant"], publishedOnly: false })
  ).items;
  const product = products.find((row) => row.doc.title === "Imported mug");
  const variant = variants.find((row) => row.doc.sku === "IMPORT-1");
  expect(product?.doc).toMatchObject({
    productType: "simple",
    published: true,
    mpn: "0000987600",
    costCents: 525,
    categories: [expect.any(String)],
  });
  expect(variant?.doc).toMatchObject({
    product: product?.id,
    priceCents: 2450,
    costOverrideEnabled: false,
    costCents: 0,
    currency: "USD",
    inventory: 5,
    trackInventory: true,
    backorders: "inherit",
  });
  expect(
    (await storage.queryDocuments({ collections: ["product_category"], publishedOnly: false }))
      .items,
  ).toContainEqual(expect.objectContaining({ doc: expect.objectContaining({ name: "Cups" }) }));

  const duplicate = await op("tancommerceImportProductsCsv", {
    token: staff,
    method: "POST",
    input: { csv },
  });
  expect(await duplicate.json()).toMatchObject({
    result: { status: "imported", imported: 0, updated: 0, skipped: 1, errors: [] },
  });

  const updateCsv =
    "Type,SKU,Name,Published,Regular price,Cost of goods,TanCommerce currency\n" +
    "simple,IMPORT-1,Renamed mug,1,25.00,6.00,USD\n";
  const updated = await op("tancommerceImportProductsCsv", {
    token: staff,
    method: "POST",
    input: { csv: updateCsv, updateExisting: true },
  });
  expect(updated.status, await updated.clone().text()).toBe(200);
  expect(await updated.json()).toMatchObject({
    result: { status: "imported", imported: 0, updated: 1, skipped: 0, errors: [] },
  });
  storage = await getStorage();
  products = (await storage.queryDocuments({ collections: ["product"], publishedOnly: false }))
    .items;
  variants = (
    await storage.queryDocuments({ collections: ["product_variant"], publishedOnly: false })
  ).items;
  expect(products.find((row) => row.id === product?.id)?.doc).toMatchObject({
    title: "Renamed mug",
    costCents: 600,
    mpn: "0000987600",
  });
  expect(products.find((row) => row.id === product?.id)?.doc.categories).toEqual(
    product?.doc.categories,
  );
  expect(variants.find((row) => row.id === variant?.id)?.doc).toMatchObject({
    priceCents: 2500,
    sku: "IMPORT-1",
    costOverrideEnabled: false,
    costCents: 0,
  });

  const clearMpn = await op("tancommerceImportProductsCsv", {
    token: staff,
    method: "POST",
    input: {
      csv:
        "Type,SKU,Name,Published,Regular price,TanCommerce currency,MPN\n" +
        "simple,IMPORT-1,Renamed mug,1,25.00,USD,\n",
      updateExisting: true,
    },
  });
  expect(clearMpn.status, await clearMpn.clone().text()).toBe(200);
  storage = await getStorage();
  products = (await storage.queryDocuments({ collections: ["product"], publishedOnly: false }))
    .items;
  expect(products.find((row) => row.id === product?.id)?.doc.mpn).toBe("");
});

it("rejects filesystem and stream paths in Images without writes or outbound fetches", async () => {
  const unsafeImageValues = [
    "/api/media/../secret",
    "/api/media/%2e%2e%2fsecret",
    "/etc/passwd",
    String.raw`C:\private\catalog.csv`,
    "//server/share/catalog.csv",
    "file:///etc/passwd",
    "phar:///outside/catalog.csv",
    "https://images.example.test/product.jpg",
    "null\0byte",
  ];
  const fetchSpy = vi.spyOn(globalThis, "fetch");

  try {
    for (const [index, image] of unsafeImageValues.entries()) {
      const response = await op("tancommerceImportProductsCsv", {
        token: staff,
        method: "POST",
        input: {
          csv:
            "Type,SKU,Name,Published,Regular price,TanCommerce currency,Images\n" +
            `simple,UNSAFE-IMAGE-${index},Unsafe image ${index},1,10.00,USD,${image}\n`,
        },
      });
      expect(response.status, await response.clone().text()).toBe(200);
      expect(await response.json()).toMatchObject({
        result: {
          status: "invalid",
          imported: 0,
          updated: 0,
          errors: [expect.objectContaining({ row: 2, field: "Images" })],
        },
      });
    }

    expect(fetchSpy).not.toHaveBeenCalled();
    const products = await (
      await getStorage()
    ).queryDocuments({ collections: ["product"], publishedOnly: false });
    expect(
      products.items.some(
        (product) =>
          typeof product.doc.title === "string" && product.doc.title.startsWith("Unsafe image "),
      ),
    ).toBe(false);
  } finally {
    fetchSpy.mockRestore();
  }
});

it("rejects unsupported or unconfigured rows before writing any product", async () => {
  const csv =
    "Type,SKU,Name,Published,Regular price,TanCommerce currency,Categories,Shipping class\n" +
    "simple,GOOD-ROW,Valid product,1,10.00,USD,Created category,\n" +
    "simple,BAD-ROW,Unsupported product,1,10.00,USD,Other category,missing-class\n";
  const response = await op("tancommerceImportProductsCsv", {
    token: staff,
    method: "POST",
    input: { csv },
  });
  expect(response.status, await response.clone().text()).toBe(200);
  expect(await response.json()).toMatchObject({
    result: {
      status: "invalid",
      imported: 0,
      updated: 0,
      skipped: 0,
      errors: [expect.objectContaining({ row: 3, field: "Shipping class" })],
    },
  });
  const products = await (
    await getStorage()
  ).queryDocuments({
    collections: ["product"],
    publishedOnly: false,
  });
  expect(products.items.some((product) => product.doc.title === "Valid product")).toBe(false);
  const categories = await (
    await getStorage()
  ).queryDocuments({
    collections: ["product_category"],
    publishedOnly: false,
  });
  expect(categories.items.some((category) => category.doc.name === "Created category")).toBe(false);
});

it("rejects formula-like MPN values before writing catalog documents", async () => {
  const response = await op("tancommerceImportProductsCsv", {
    token: staff,
    method: "POST",
    input: {
      csv:
        "Type,SKU,Name,Published,Regular price,TanCommerce currency,MPN\n" +
        "simple,FORMULA-MPN-IMPORT,Formula part,1,10.00,USD,=HYPERLINK(1)\n",
    },
  });
  expect(response.status, await response.clone().text()).toBe(200);
  expect(await response.json()).toMatchObject({
    result: {
      status: "invalid",
      imported: 0,
      updated: 0,
      errors: [expect.objectContaining({ row: 2, field: "MPN" })],
    },
  });
  const products = await (
    await getStorage()
  ).queryDocuments({ collections: ["product"], publishedOnly: false });
  expect(products.items.some((product) => product.doc.title === "Formula part")).toBe(false);
});

it("requires staff publish permission and rejects cross-origin preview requests", async () => {
  const input = {
    csv: "SKU,Name,Published,Regular price,TanCommerce currency\nMUG-1,Mug,1,1.00,USD",
  };
  for (const token of [undefined, viewer]) {
    const response = await op("tancommercePreviewProductsCsvImport", {
      token,
      method: "POST",
      input,
    });
    expect(response.status).not.toBe(200);
  }
  const crossOrigin = await op("tancommercePreviewProductsCsvImport", {
    token: staff,
    method: "POST",
    input,
    requestOrigin: "https://untrusted.example.test",
  });
  expect(crossOrigin.status).not.toBe(200);
});

it("does not convert or update an existing non-simple product from a matching SKU", async () => {
  await commitDocument("product", "import-variable", {
    title: "Existing variable product",
    productType: "variable",
    published: false,
  });
  await commitDocument("product_variant", "import-variable-variant", {
    product: "import-variable",
    sku: "VARIABLE-IMPORT-1",
    currency: "USD",
    priceCents: 3000,
    inventory: 1,
    isActive: true,
    published: false,
  });
  const response = await op("tancommerceImportProductsCsv", {
    token: staff,
    method: "POST",
    input: {
      csv:
        "Type,SKU,Name,Published,Regular price,TanCommerce currency\n" +
        "simple,VARIABLE-IMPORT-1,Do not convert,1,10.00,USD",
      updateExisting: true,
    },
  });
  expect(await response.json()).toMatchObject({
    result: {
      status: "invalid",
      errors: [
        expect.objectContaining({ field: "SKU", message: expect.stringContaining("sole variant") }),
      ],
    },
  });
  const products = await (
    await getStorage()
  ).queryDocuments({
    collections: ["product"],
    publishedOnly: false,
  });
  expect(products.items.find((product) => product.id === "import-variable")?.doc).toMatchObject({
    title: "Existing variable product",
    productType: "variable",
    published: false,
  });
});

it("exports ordered product links by unique simple SKU and reports unrepresentable links", async () => {
  for (const [id, sku, type] of [
    ["link-a", "LINK-A", "simple"],
    ["link-b", "LINK-B", "simple"],
    ["link-variable", "LINK-VARIABLE", "variable"],
  ] as const) {
    await commitDocument("product", id, { title: id, productType: type, published: true });
    await commitDocument("product_variant", id + "-variant", {
      product: id,
      sku,
      currency: "USD",
      priceCents: 100,
      inventory: 3,
      published: true,
    });
  }
  await commitDocument("product", "link-source", {
    title: "Linked source",
    productType: "simple",
    published: true,
    upsells: ["link-b", "link-a"],
    crossSells: ["link-a", "link-variable"],
  });
  await commitDocument("product_variant", "link-source-variant", {
    product: "link-source",
    sku: "LINK-SOURCE",
    currency: "USD",
    priceCents: 200,
    inventory: 2,
    published: true,
  });
  const response = await op("tancommerceExportProductsCsv", {
    token: staff,
    input: { skus: ["LINK-SOURCE"] },
  });
  expect(response.status, await response.clone().text()).toBe(200);
  const result = exportResultSchema.parse(await response.json()).result;
  expect(result.csv).toContain('"LINK-B, LINK-A"');
  expect(result.csv).not.toContain("LINK-VARIABLE");
  expect(result.omissions).toContainEqual(
    expect.objectContaining({ productId: "link-source", field: "Cross-sells" }),
  );
  expect(result.omissions).not.toContainEqual(
    expect.objectContaining({ productId: "link-source", field: "Upsells" }),
  );
}, 30_000);

it("does not import a simple product over a variable parent SKU", async () => {
  await commitDocument("product", "variable-parent", {
    title: "Variable parent",
    slug: "variable-parent",
    productType: "variable",
    sku: "PARENT-SKU",
    published: true,
  });
  const response = await op("tancommerceImportProductsCsv", {
    token: staff,
    method: "POST",
    input: {
      csv: "Name,SKU,Type,Regular price\nSimple,PARENT-SKU,simple,10",
      defaultCurrency: "USD",
    },
  });
  const body = z.object({ result: z.object({ status: z.string() }) }).parse(await response.json());
  expect(body.result.status).toBe("invalid");
});
