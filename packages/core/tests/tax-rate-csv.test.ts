import { expect, it } from "vite-plus/test";
import {
  parseTaxRateCsv,
  serializeTaxRateCsv,
  TAX_RATE_CSV_HEADERS,
  TAX_RATE_CSV_MAX_BYTES,
  TAX_RATE_CSV_MAX_ROWS,
} from "../src/tax-rate-csv.ts";

const header = TAX_RATE_CSV_HEADERS.join(",");

it("parses WooCommerce columns, semicolon locations, flags, and quoted text", () => {
  const parsed = parseTaxRateCsv(
    `${header}\r\nUS,CA,94103; 94104,"San Francisco; Oakland",8.25,"VAT, local",1,1,0,\r\n`,
  );

  expect(parsed.errors).toEqual([]);
  expect(parsed.rows).toEqual([
    {
      row: 2,
      name: "VAT, local",
      country: "US",
      region: "CA",
      postcodes: ["94103", "94104"],
      cities: ["San Francisco", "Oakland"],
      rateBps: 825,
      priority: 1,
      compound: true,
      shipping: false,
      taxClass: "",
    },
  ]);
});

it("accepts documented postcode heading variants and maps wildcards", () => {
  const parsed = parseTaxRateCsv(
    `Country code,State code,ZIP/Postcode,City,Rate %,Tax name,Priority,Compound,Shipping,Tax class\n*,*,*,*,0,No tax,0,0,1,`,
  );

  expect(parsed).toMatchObject({
    errors: [],
    rows: [
      {
        row: 2,
        country: "*",
        region: "",
        postcodes: [],
        cities: [],
        rateBps: 0,
        priority: 0,
        compound: false,
        shipping: true,
      },
    ],
  });
});

it("rejects a wrong header, unsupported precision, formula text, and unknown classes", () => {
  const wrongHeader = parseTaxRateCsv(
    "Country,State,Postcode,City,Rate,Name,Priority,Compound,Shipping,Class\n",
  );
  const unsupportedPrecision = parseTaxRateCsv(`${header}\nUS,CA,*,*,8.875,VAT,1,0,1,`);
  const formula = parseTaxRateCsv(`${header}\nUS,CA,*,*,8.25,=SUM(A1:A2),1,0,1,`);
  const unknownClass = parseTaxRateCsv(
    `${header}\nUS,CA,*,*,8.25,VAT,1,0,1,reduced-rate`,
    new Set(),
  );

  expect(wrongHeader.errors).toContainEqual(expect.objectContaining({ row: 1, field: "header" }));
  expect(unsupportedPrecision.errors).toContainEqual(
    expect.objectContaining({ row: 2, field: "rate" }),
  );
  expect(formula.errors).toContainEqual(expect.objectContaining({ row: 2, field: "name" }));
  expect(unknownClass.errors).toContainEqual(
    expect.objectContaining({ row: 2, field: "taxClass" }),
  );
  expect(unsupportedPrecision.rows).toEqual([]);
});

it("does not retain valid rows when another row has invalid columns", () => {
  const parsed = parseTaxRateCsv(`${header}\nUS,CA,*,*,8.25,VAT,1,0,1,\nUS,CA,*,*,8.25,VAT,1,0,1`);

  expect(parsed.errors).toContainEqual(expect.objectContaining({ row: 3, field: "columns" }));
  expect(parsed.rows).toEqual([]);
});

it("exports a WooCommerce-compatible ten-column CSV that round-trips supported values", () => {
  const csv = serializeTaxRateCsv([
    {
      name: 'VAT "North", standard',
      country: "US",
      region: "CA",
      postcodes: ["94103", "94104"],
      cities: ["San Francisco", "Oakland"],
      rateBps: 825,
      priority: 1,
      compound: true,
      shipping: false,
      taxClass: "reduced-rate",
    },
  ]);
  const reparsed = parseTaxRateCsv(csv, new Set(["reduced-rate"]));

  expect(csv.split("\n")[0]).toBe(header);
  expect(reparsed.errors).toEqual([]);
  expect(reparsed.rows).toEqual([
    {
      row: 2,
      name: 'VAT "North", standard',
      country: "US",
      region: "CA",
      postcodes: ["94103", "94104"],
      cities: ["San Francisco", "Oakland"],
      rateBps: 825,
      priority: 1,
      compound: true,
      shipping: false,
      taxClass: "reduced-rate",
    },
  ]);
});

it("rejects spreadsheet formula text during export", () => {
  expect(() =>
    serializeTaxRateCsv([
      {
        name: '=HYPERLINK("https://example.test")',
        country: "US",
        rateBps: 825,
        priority: 1,
      },
    ]),
  ).toThrow("spreadsheet formula marker");
});

it("enforces the configured byte and row caps before import", () => {
  const oversized = parseTaxRateCsv(`${header}\n${"x".repeat(TAX_RATE_CSV_MAX_BYTES)}`);
  const rows = Array.from(
    { length: TAX_RATE_CSV_MAX_ROWS + 1 },
    () => "US,CA,*,*,8.25,Sales tax,1,0,1,",
  );
  const tooManyRows = parseTaxRateCsv(`${header}\n${rows.join("\n")}`);

  expect(oversized.errors).toContainEqual(expect.objectContaining({ field: "csv" }));
  expect(tooManyRows.errors).toContainEqual(expect.objectContaining({ field: "csv" }));
  expect(tooManyRows.rows).toEqual([]);
});

it("rejects exported priorities and countries that cannot be reimported", () => {
  const record = {
    name: "Sales tax",
    country: "US",
    rateBps: 825,
    priority: -1,
  };
  expect(() => serializeTaxRateCsv([record])).toThrow("priority");
  expect(() => serializeTaxRateCsv([{ ...record, country: "USA", priority: 1 }])).toThrow(
    "country",
  );
});
