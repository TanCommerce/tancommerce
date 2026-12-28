import { expect, it } from "vite-plus/test";
import { parseProductCsvImport } from "../src/product-csv-import.ts";

const headers = "Type,SKU,Name,Published,Regular price,TanCommerce currency";

it("parses a supported simple product row and converts prices to integer minor units", () => {
  const parsed = parseProductCsvImport(`${headers}\nsimple,MUG-1,"Travel mug",1,24.50,USD`);

  expect(parsed).toMatchObject({
    errors: [],
    rows: [
      {
        row: 2,
        sku: "MUG-1",
        name: "Travel mug",
        published: true,
        virtual: false,
        regularPriceCents: 2450,
        currency: "USD",
      },
    ],
  });
});

it("parses the optional WooCommerce cost-of-goods column into minor units", () => {
  const parsed = parseProductCsvImport(
    "Type,SKU,Name,Published,Regular price,Cost of goods,TanCommerce currency\n" +
      "simple,MUG-COGS,Costed mug,1,24.50,8.75,USD",
  );

  expect(parsed.errors).toEqual([]);
  expect(parsed.rows[0]?.costCents).toBe(875);
  expect(parsed.rows[0]?.present).toContain("Cost of goods");
  expect(
    parseProductCsvImport(
      "Type,SKU,Name,Published,Regular price,Cost of goods,TanCommerce currency\n" +
        "simple,MUG-COGS,Costed mug,1,24.50,8.755,USD",
    ).errors,
  ).toContainEqual(expect.objectContaining({ field: "Cost of goods" }));
});

it("uses an explicit fallback currency for WooCommerce files without the TanCommerce column", () => {
  const parsed = parseProductCsvImport(
    `Type,SKU,Name,Published,Regular price\n"simple, virtual",REMOTE-1,"Video guide",-1,9.99`,
    "GBP",
  );

  expect(parsed).toMatchObject({
    errors: [],
    rows: [{ sku: "REMOTE-1", virtual: true, published: false, currency: "GBP" }],
  });
});

it("parses supported product fields and escaped taxonomy commas", () => {
  const parsed = parseProductCsvImport(
    "Type,SKU,Name,Published,Regular price,TanCommerce currency,Description,Categories,Tags,Stock,In stock?,Backorders allowed?,Tax status,Visibility in catalog,Weight (kg)\n" +
      'simple,TEA-1,Tea,1,10.00,NGN,"Green\ntea","Food\\, pantry,Tea > Herbal","gift\\,seasonal",7,1,notify,taxable,visible,0.5',
    undefined,
    "lbs",
  );

  expect(parsed.errors).toEqual([]);
  expect(parsed.rows[0]).toMatchObject({
    sku: "TEA-1",
    description: "Green\ntea",
    categories: [["Food, pantry"], ["Tea", "Herbal"]],
    tags: ["gift,seasonal"],
    inventory: 7,
    trackInventory: true,
    backorders: "notify",
    taxStatus: "taxable",
    catalogVisibility: "visible",
    weight: "1.102311",
  });
});

it("preserves an MPN as text, including leading zeros, and allows an explicit clear", () => {
  const parsed = parseProductCsvImport(
    "Type,SKU,Name,Published,Regular price,TanCommerce currency,MPN\n" +
      "simple,PART-1,Part,1,10.00,USD,0000123400\n" +
      "simple,PART-2,No part number,1,10.00,USD,",
  );

  expect(parsed.errors).toEqual([]);
  expect(
    parsed.rows.map(({ mpn, present }) => ({ mpn, present: present.includes("MPN") })),
  ).toEqual([
    { mpn: "0000123400", present: true },
    { mpn: "", present: true },
  ]);
});

it("rejects unsupported product types, non-empty unsupported fields, invalid status, and formula cells", () => {
  const parsed = parseProductCsvImport(
    `${headers},Images,"GTIN, UPC, EAN, or ISBN"\n` +
      "variable,VAR-1,Variable product,1,10.00,USD,,\n" +
      "simple,IMG-1,Has image,1,10.00,USD,https://cdn.example.test/item.jpg,\n" +
      "simple,PRIVATE-1,Private status,0,10.00,USD,,\n" +
      "simple,FORMULA-1,=HYPERLINK(1),1,10.00,USD,,",
  );

  expect(parsed.rows).toEqual([]);
  expect(parsed.errors).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ row: 2, field: "Type" }),
      expect.objectContaining({ row: 3, field: "Images" }),
      expect.objectContaining({ row: 4, field: "Published" }),
      expect.objectContaining({ row: 5, field: "Name" }),
    ]),
  );

  const formulaMpn = parseProductCsvImport(
    "Type,SKU,Name,Published,Regular price,TanCommerce currency,MPN\n" +
      "simple,PART-3,Part,1,10.00,USD,=2+2",
  );
  expect(formulaMpn.rows).toEqual([]);
  expect(formulaMpn.errors).toContainEqual(expect.objectContaining({ row: 2, field: "MPN" }));
});

it("rejects incomplete, malformed, duplicate-header, or extra-width rows", () => {
  const malformed = parseProductCsvImport(`${headers}\nsimple,MUG-1,"Unclosed,1.00,USD`);
  const tooWide = parseProductCsvImport(`${headers}\nsimple,MUG-1,Mug,1,1.00,USD,extra`);
  const duplicateHeader = parseProductCsvImport(
    "Type,SKU,Name,Published,Regular price,SKU\nsimple,MUG-1,Mug,1,1.00,MUG-2",
  );
  const duplicateSku = parseProductCsvImport(
    `${headers}\nsimple,MUG-1,Mug,1,1.00,USD\nsimple,MUG-1,Another mug,1,2.00,USD`,
  );

  expect(malformed.errors[0]?.field).toBe("csv");
  expect(tooWide.errors).toEqual([expect.objectContaining({ row: 2, field: "columns" })]);
  expect(duplicateHeader.errors).toEqual(
    expect.arrayContaining([expect.objectContaining({ row: 1, field: "header" })]),
  );
  expect(duplicateSku.errors).toContainEqual(expect.objectContaining({ row: 3, field: "SKU" }));
});

it("requires an explicit supported type and valid calendar sale dates", () => {
  const emptyType = parseProductCsvImport(`${headers}\n,MUG-1,Mug,1,1.00,USD`);
  const invalidDate = parseProductCsvImport(
    `${headers},Date sale price starts\nsimple,MUG-1,Mug,1,1.00,USD,2026-02-30`,
  );
  expect(emptyType.errors).toContainEqual(expect.objectContaining({ row: 2, field: "Type" }));
  expect(invalidDate.errors).toContainEqual(
    expect.objectContaining({ row: 2, field: "Date sale price starts" }),
  );
});

it("requires a fallback currency and enforces byte and row limits", () => {
  const noCurrency = parseProductCsvImport(
    "Type,SKU,Name,Published,Regular price\nsimple,MUG-1,Mug,1,1.00",
  );
  const tooLarge = parseProductCsvImport(`${headers}\n${"x".repeat(1_048_576)}`);
  const tooManyRows = parseProductCsvImport(
    `${headers}\n${Array.from({ length: 5001 }, (_, index) => `simple,SKU-${index},Mug,1,1.00,USD`).join("\n")}`,
  );

  expect(noCurrency.errors).toEqual([expect.objectContaining({ row: 2, field: "currency" })]);
  expect(tooLarge.errors[0]?.message).toContain("byte");
  expect(tooManyRows.errors[0]?.message).toContain("row");
});

it("validates explicit TanCommerce slugs and rejects duplicates", () => {
  const header = "Type,SKU,Name,Published,Regular price,TanCommerce currency,TanCommerce slug\n";
  const valid = parseProductCsvImport(header + "simple,A,Mug,1,1.00,USD,old-mug");
  expect(valid.errors).toEqual([]);
  expect(valid.rows[0]?.slug).toBe("old-mug");
  const invalid = parseProductCsvImport(header + "simple,A,Mug,1,1.00,USD,Bad Slug");
  expect(invalid.errors.some(({ field }) => field === "TanCommerce slug")).toBe(true);
  const duplicate = parseProductCsvImport(
    header + "simple,A,Mug,1,1.00,USD,old-mug\nsimple,B,Cup,1,1.00,USD,old-mug",
  );
  expect(duplicate.errors.some(({ field }) => field === "TanCommerce slug")).toBe(true);
});

it("rejects ambiguous, self, store-local and escaped linked SKU references", () => {
  const header = headers + ",Upsells\n";
  const valid = parseProductCsvImport(header + 'simple,A,Item,1,10,USD,"B, C"');
  expect(valid.errors).toEqual([]);
  expect(valid.rows[0]?.upsells).toEqual(["B", "C"]);
  for (const links of ["A", "id:42", "B,B", String.raw`B\,C`]) {
    const quoted = '"' + links + '"';
    expect(
      parseProductCsvImport(header + "simple,A,Item,1,10,USD," + quoted).errors,
    ).toContainEqual(expect.objectContaining({ field: "Upsells" }));
  }
});

it("keeps the largest supported minor-unit amount exact and rejects overflow", () => {
  const valid = parseProductCsvImport(`${headers}\nsimple,EXACT,Exact,1,90071992547409.91,EUR`);
  expect(valid.errors).toEqual([]);
  expect(valid.rows[0]?.regularPriceCents).toBe(Number.MAX_SAFE_INTEGER);
  const overflow = parseProductCsvImport(`${headers}\nsimple,LARGE,Large,1,90071992547409.92,EUR`);
  expect(overflow.errors).toEqual([expect.objectContaining({ field: "Regular price" })]);
});

it("imports JPY prices as whole yen and rejects fractional yen", () => {
  const valid = parseProductCsvImport(`${headers}\nsimple,YEN,Yen,1,1400,JPY`);
  expect(valid.errors).toEqual([]);
  expect(valid.rows[0]).toMatchObject({ currency: "JPY", regularPriceCents: 1400 });
  const invalid = parseProductCsvImport(`${headers}\nsimple,BAD,Yen,1,14.00,JPY`);
  expect(invalid.errors).toEqual([expect.objectContaining({ field: "Regular price" })]);
});
