import { decodeWooCsvDescription, encodeWooCsvDescription } from "../src/product-csv.ts";
import { expect, it } from "vite-plus/test";
import {
  PRODUCT_CSV_HEADERS,
  PRODUCT_CSV_MAX_BYTES,
  PRODUCT_CSV_MAX_ROWS,
  formatProductCsvPrice,
  productCsvHeaders,
  serializeProductCsv,
} from "../src/index.ts";

it("uses the WooCommerce 11.4.1 product export columns and appends TanCommerce currency", () => {
  expect(PRODUCT_CSV_HEADERS).toEqual([
    "ID",
    "Type",
    "SKU",
    "GTIN, UPC, EAN, or ISBN",
    "MPN",
    "Name",
    "Published",
    "Is featured?",
    "Visibility in catalog",
    "Short description",
    "Description",
    "Date sale price starts",
    "Date sale price ends",
    "Tax status",
    "Tax class",
    "In stock?",
    "Stock",
    "Low stock amount",
    "Backorders allowed?",
    "Sold individually?",
    "Weight (kg)",
    "Length (cm)",
    "Width (cm)",
    "Height (cm)",
    "Allow customer reviews?",
    "Purchase note",
    "Sale price",
    "Regular price",
    "Categories",
    "Tags",
    "Shipping class",
    "Images",
    "Download limit",
    "Download expiry days",
    "Parent",
    "Grouped products",
    "Upsells",
    "Cross-sells",
    "External URL",
    "Button text",
    "Position",
    "Commodity code (HS code)",
    "Country of origin",
    "Customs description",
    "Cost of goods",
    "TanCommerce currency",
    "TanCommerce slug",
  ]);
  expect(productCsvHeaders("lbs")[20]).toBe("Weight (lbs)");
});

it("quotes text using CSV rules and formats one supported product row", () => {
  const csv = serializeProductCsv(
    [
      {
        Type: "simple",
        SKU: "MUG-01",
        Name: 'Mug, "North"',
        Published: "1",
        Description: "Stoneware\nBlue glaze",
        "In stock?": "1",
        Stock: "4",
        "Backorders allowed?": "0",
        "Sold individually?": "0",
        "Regular price": "23.00",
        "Cost of goods": "8.50",
        "TanCommerce currency": "USD",
      },
    ],
    "kg",
  );

  expect(csv.split("\n")[0]).toContain("Weight (kg)");
  expect(csv).toContain('simple,MUG-01,,,"Mug, ""North""",1');
  expect(csv).toContain(",8.50,USD");
  expect(csv).toContain('"Stoneware\nBlue glaze"');
  expect(csv.endsWith("\n")).toBe(true);
});

it("rejects spreadsheet formulas and enforces row and byte limits", () => {
  expect(() => serializeProductCsv([{ Name: ' =HYPERLINK("https://example.test")' }])).toThrow(
    "spreadsheet formula marker",
  );
  expect(() =>
    serializeProductCsv(Array.from({ length: PRODUCT_CSV_MAX_ROWS + 1 }, () => ({}))),
  ).toThrow(`${PRODUCT_CSV_MAX_ROWS}`);
  expect(() => serializeProductCsv([{ Description: "x".repeat(PRODUCT_CSV_MAX_BYTES) }])).toThrow(
    `${PRODUCT_CSV_MAX_BYTES}`,
  );
});

it("serializes currency amounts using their exact minor-unit scale", () => {
  expect(formatProductCsvPrice(1234, "JPY")).toBe("1234");
  expect(formatProductCsvPrice(1234, "KWD")).toBe("1.234");
  expect(formatProductCsvPrice(Number.MAX_SAFE_INTEGER)).toBe("90071992547409.91");
});

it("round trips WooCommerce description newlines and literal escape sequences", () => {
  const input = "First\nSecond \\n literal";
  const encoded = String.raw`First\nSecond \\n literal`;
  expect(encodeWooCsvDescription(input)).toBe(encoded);
  expect(decodeWooCsvDescription(encoded)).toBe(input);
});
