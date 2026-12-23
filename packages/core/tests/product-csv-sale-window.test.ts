import { commitDocument, getStorage } from "@tanstack/cms-core/server";
import { expect, it, vi } from "vite-plus/test";
import { readCatalogProduct } from "../src/catalog.ts";
import { loadCatalogSelection } from "../src/cart-store.ts";
import { parseProductCsvImport } from "../src/product-csv-import.ts";
import { op, owner, setItem, staff } from "./checkout-fixture.ts";

async function updateProduct(csv: string) {
  const response = await op("tancommerceImportProductsCsv", {
    token: staff,
    method: "POST",
    input: { csv, updateExisting: true },
  });
  expect(response.status, await response.clone().text()).toBe(200);
  expect(await response.json()).toMatchObject({ result: { updated: 1, errors: [] } });
}

it("keeps a CSV date-only sale active through the last store-local day", async () => {
  await commitDocument("store_settings", "time-zone", {
    key: "time_zone",
    valueJson: "America/New_York",
    published: false,
  });
  const csv =
    "Type,SKU,Name,Published,Regular price,Sale price,TanCommerce currency,Date sale price starts,Date sale price ends\n" +
    "simple,SALE-DAY,Sale cup,1,50.00,35.00,USD,2026-11-01,2026-11-01\n";
  const imported = await op("tancommerceImportProductsCsv", {
    token: staff,
    method: "POST",
    input: { csv },
  });
  expect(imported.status, await imported.clone().text()).toBe(200);
  expect(await imported.json()).toMatchObject({ result: { imported: 1, errors: [] } });
  const storage = await getStorage();
  const products = await storage.queryDocuments({ collections: ["product"], publishedOnly: false });
  const variants = await storage.queryDocuments({
    collections: ["product_variant"],
    publishedOnly: false,
  });
  const product = products.items.find(({ doc }) => doc.title === "Sale cup");
  const variant = variants.items.find(({ doc }) => doc.sku === "SALE-DAY");
  if (!product || !variant) {
    throw new Error("Imported product or variant missing");
  }
  expect(variant.doc).toMatchObject({
    saleStartsOn: "2026-11-01",
    saleEndsOn: "2026-11-01",
    salePriceEnabled: true,
  });

  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(new Date("2026-11-01T03:59:59.999Z"));
    await expect(loadCatalogSelection(variant.id, 1)).resolves.toMatchObject({
      item: { unitAmount: 5000 },
      onSale: false,
    });
    const cart = await setItem(owner, variant.id, 1);
    expect(cart.status, await cart.clone().text()).toBe(200);

    for (const instant of ["2026-11-01T04:00:00.000Z", "2026-11-02T04:59:59.999Z"]) {
      vi.setSystemTime(new Date(instant));
      await expect(readCatalogProduct(product.id)).resolves.toMatchObject({
        variants: [{ price: { amount: 3500 }, onSale: true }],
      });
      const quote = await op("tancommerceGetCheckoutQuote", { token: owner });
      expect(quote.status, await quote.clone().text()).toBe(200);
      expect(await quote.json()).toMatchObject({ result: { subtotal: 3500 } });
    }

    vi.setSystemTime(new Date("2026-11-02T05:00:00.000Z"));
    await expect(loadCatalogSelection(variant.id, 1)).resolves.toMatchObject({
      item: { unitAmount: 5000 },
      onSale: false,
    });
    const expired = await op("tancommerceGetCheckoutQuote", { token: owner });
    expect(expired.status, await expired.clone().text()).toBe(200);
    expect(await expired.json()).toMatchObject({ result: { subtotal: 5000 } });
  } finally {
    vi.useRealTimers();
  }

  const headers = "Type,SKU,Name,Published,Regular price,TanCommerce currency";
  await updateProduct(`${headers}\nsimple,SALE-DAY,Sale cup,1,50.00,USD`);
  expect((await storage.getDocument("product_variant", variant.id))?.doc).toMatchObject({
    saleStartsOn: "2026-11-01",
    saleEndsOn: "2026-11-01",
  });
  await updateProduct(
    `${headers},Date sale price starts,Date sale price ends\nsimple,SALE-DAY,Sale cup,1,50.00,USD,,`,
  );
  expect((await storage.getDocument("product_variant", variant.id))?.doc).toMatchObject({
    saleStartsOn: "",
    saleEndsOn: "",
  });
}, 30_000);

it("rejects invalid and time-bearing CSV sale dates before import", () => {
  for (const value of ["2026-02-30", "2026-11-01T23:59:59Z"]) {
    const parsed = parseProductCsvImport(
      "Type,SKU,Name,Published,Regular price,TanCommerce currency,Date sale price ends\n" +
        `simple,SALE-DAY,Sale cup,1,50.00,USD,${value}`,
    );
    expect(parsed.rows).toEqual([]);
    expect(parsed.errors).toContainEqual(
      expect.objectContaining({ field: "Date sale price ends" }),
    );
  }
});
