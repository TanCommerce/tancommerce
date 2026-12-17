/** WooCommerce 11.3.2 tax-rate CSV headings in their exported order. */
export const TAX_RATE_CSV_HEADERS = [
  "Country code",
  "State code",
  "Postcode / ZIP",
  "City",
  "Rate %",
  "Tax name",
  "Priority",
  "Compound",
  "Shipping",
  "Tax class",
] as const;

export const TAX_RATE_CSV_MAX_BYTES = 1_048_576;
export const TAX_RATE_CSV_MAX_ROWS = 5000;

export type TaxRateCsvRow = Readonly<{
  row: number;
  name: string;
  country: string;
  region: string;
  postcodes: ReadonlyArray<string>;
  cities: ReadonlyArray<string>;
  rateBps: number;
  priority: number;
  compound: boolean;
  shipping: boolean;
  taxClass: string;
}>;

export type TaxRateCsvIssue = Readonly<{
  row: number;
  field: string;
  message: string;
}>;

type CsvRecord = Readonly<{ row: number; cells: ReadonlyArray<string> }>;

function tokenizeCsv(source: string): { records: Array<CsvRecord>; issue?: TaxRateCsvIssue } {
  const records: Array<CsvRecord> = [];
  let cells: Array<string> = [];
  let value = "";
  let row = 1;
  let recordRow = 1;
  let quoted = false;
  let quoteClosed = false;

  const finishRecord = () => {
    cells.push(value);
    if (cells.some((cell) => cell !== "")) {
      records.push({ row: recordRow, cells });
    }
    cells = [];
    value = "";
    quoteClosed = false;
  };

  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (character === undefined) {
      continue;
    }

    if (quoted) {
      if (character === '"') {
        if (source[index + 1] === '"') {
          value += '"';
          index += 1;
        } else {
          quoted = false;
          quoteClosed = true;
        }
      } else {
        value += character;
        if (character === "\n") {
          row += 1;
        } else if (character === "\r" && source[index + 1] !== "\n") {
          row += 1;
        }
      }
      continue;
    }

    if (quoteClosed) {
      if (character === " " || character === "\t") {
        continue;
      }
      if (character === ",") {
        cells.push(value);
        value = "";
        quoteClosed = false;
        continue;
      }
      if (character === "\n" || character === "\r") {
        finishRecord();
        if (character === "\r" && source[index + 1] === "\n") {
          index += 1;
        }
        row += 1;
        recordRow = row;
        continue;
      }
      return {
        records,
        issue: {
          row,
          field: "csv",
          message: "Unexpected text follows a quoted CSV field.",
        },
      };
    }

    if (character === '"') {
      if (value !== "") {
        return {
          records,
          issue: { row, field: "csv", message: "A quote must begin a CSV field." },
        };
      }
      quoted = true;
    } else if (character === ",") {
      cells.push(value);
      value = "";
    } else if (character === "\n" || character === "\r") {
      finishRecord();
      if (character === "\r" && source[index + 1] === "\n") {
        index += 1;
      }
      row += 1;
      recordRow = row;
    } else {
      value += character;
    }
  }

  if (quoted) {
    return {
      records,
      issue: { row, field: "csv", message: "A quoted CSV field is not closed." },
    };
  }
  if (cells.length > 0 || value !== "" || quoteClosed) {
    finishRecord();
  }
  return { records };
}

function normalizeHeader(value: string) {
  return value.trim().toLowerCase().replaceAll(/\s+/g, " ");
}

function isSpreadsheetFormula(value: string) {
  return /^[=+\-@]/.test(value.trimStart());
}

function parseRateBps(value: string): number | undefined {
  if (!/^\d+(?:\.\d{1,2})?$/.test(value)) {
    return undefined;
  }
  const [wholeText = "", fractionText = ""] = value.split(".");
  const whole = Number(wholeText);
  const fraction = fractionText === "" ? 0 : Number(fractionText.padEnd(2, "0"));
  const rateBps = whole * 100 + fraction;
  return Number.isSafeInteger(rateBps) ? rateBps : undefined;
}

function parseInteger(value: string): number | undefined {
  if (!/^\d+$/.test(value)) {
    return undefined;
  }
  const result = Number(value);
  return Number.isSafeInteger(result) ? result : undefined;
}

function parseBoolean(value: string): boolean | undefined {
  switch (value.trim().toLowerCase()) {
    case "0":
    case "false":
      return false;
    case "1":
    case "true":
      return true;
    default:
      return undefined;
  }
}

function parseLocationList(value: string, wildcardMeansEmpty: boolean) {
  const entries = value
    .split(";")
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (wildcardMeansEmpty && entries.includes("*")) {
    return [];
  }
  return entries;
}

/** Parse the supported English WooCommerce tax-rate CSV shape without partial acceptance. */
export function parseTaxRateCsv(
  input: string,
  knownTaxClasses?: ReadonlySet<string>,
): { rows: Array<TaxRateCsvRow>; errors: Array<TaxRateCsvIssue> } {
  if (typeof input !== "string" || input.length === 0) {
    return {
      rows: [],
      errors: [{ row: 1, field: "csv", message: "Choose a non-empty tax-rate CSV file." }],
    };
  }
  if (new TextEncoder().encode(input).byteLength > TAX_RATE_CSV_MAX_BYTES) {
    return {
      rows: [],
      errors: [
        {
          row: 1,
          field: "csv",
          message: `The CSV exceeds the ${TAX_RATE_CSV_MAX_BYTES}-byte import limit.`,
        },
      ],
    };
  }

  const source = input.startsWith("\uFEFF") ? input.slice(1) : input;
  const parsed = tokenizeCsv(source);
  const errors: Array<TaxRateCsvIssue> = parsed.issue ? [parsed.issue] : [];
  const [header, ...data] = parsed.records;
  const expected = TAX_RATE_CSV_HEADERS.map(normalizeHeader);
  const headerValues = header?.cells.map(normalizeHeader) ?? [];
  if (
    !header ||
    headerValues.length !== expected.length ||
    headerValues.some((value, index) => {
      if (index === 2) {
        return !["postcode / zip", "zip/postcode", "postcode/zip"].includes(value);
      }
      return value !== expected[index];
    })
  ) {
    errors.push({
      row: 1,
      field: "header",
      message: "Use the ten WooCommerce tax-rate columns in their documented order.",
    });
    return { rows: [], errors };
  }
  if (data.length > TAX_RATE_CSV_MAX_ROWS) {
    errors.push({
      row: TAX_RATE_CSV_MAX_ROWS + 2,
      field: "csv",
      message: `The CSV exceeds the ${TAX_RATE_CSV_MAX_ROWS}-row import limit.`,
    });
    return { rows: [], errors };
  }

  const rows: Array<TaxRateCsvRow> = [];
  for (const record of data) {
    if (record.cells.length !== TAX_RATE_CSV_HEADERS.length) {
      errors.push({
        row: record.row,
        field: "columns",
        message: "Each tax-rate row must contain exactly ten columns.",
      });
      continue;
    }
    const [
      country = "",
      region = "",
      postcodes = "",
      cities = "",
      rawRate = "",
      name = "",
      rawPriority = "",
      rawCompound = "",
      rawShipping = "",
      taxClass = "",
    ] = record.cells;
    const normalizedCountry = country.trim().toUpperCase();
    const normalizedRegion = region.trim();
    const normalizedClass = taxClass.trim();
    const rateBps = parseRateBps(rawRate.trim());
    const priority = parseInteger(rawPriority.trim());
    const compound = parseBoolean(rawCompound);
    const shipping = parseBoolean(rawShipping);
    const normalizedName = name.trim();

    if (
      !normalizedCountry ||
      (normalizedCountry !== "*" && !/^[A-Z]{2}$/.test(normalizedCountry))
    ) {
      errors.push({
        row: record.row,
        field: "country",
        message: "Enter a two-letter country code or `*`.",
      });
    }
    if (rateBps === undefined) {
      errors.push({
        row: record.row,
        field: "rate",
        message: "Enter a non-negative tax percentage with at most two decimal places.",
      });
    }
    if (priority === undefined) {
      errors.push({
        row: record.row,
        field: "priority",
        message: "Enter a non-negative whole-number priority.",
      });
    }
    if (compound === undefined) {
      errors.push({
        row: record.row,
        field: "compound",
        message: "Use 0, 1, false, or true for Compound.",
      });
    }
    if (shipping === undefined) {
      errors.push({
        row: record.row,
        field: "shipping",
        message: "Use 0, 1, false, or true for Shipping.",
      });
    }
    if (!normalizedName) {
      errors.push({ row: record.row, field: "name", message: "Tax name is required." });
    }
    if (normalizedClass && !/^[a-z0-9][a-z0-9_-]*$/.test(normalizedClass)) {
      errors.push({
        row: record.row,
        field: "taxClass",
        message: "Tax class must be a lowercase slug.",
      });
    } else if (normalizedClass && knownTaxClasses && !knownTaxClasses.has(normalizedClass)) {
      errors.push({
        row: record.row,
        field: "taxClass",
        message: "Tax class is not published in this store.",
      });
    }

    for (const [field, value] of [
      ["country", normalizedCountry],
      ["region", normalizedRegion],
      ["postcodes", postcodes],
      ["cities", cities],
      ["name", normalizedName],
      ["taxClass", normalizedClass],
    ] as const) {
      if (isSpreadsheetFormula(value)) {
        errors.push({
          row: record.row,
          field,
          message: "Spreadsheet formula text is not allowed.",
        });
      }
    }

    if (
      rateBps === undefined ||
      priority === undefined ||
      compound === undefined ||
      shipping === undefined ||
      !normalizedCountry ||
      !/^(?:[A-Z]{2}|\*)$/.test(normalizedCountry) ||
      !normalizedName ||
      (normalizedClass !== "" && !/^[a-z0-9][a-z0-9_-]*$/.test(normalizedClass)) ||
      (knownTaxClasses !== undefined &&
        normalizedClass !== "" &&
        !knownTaxClasses.has(normalizedClass)) ||
      [
        normalizedCountry,
        normalizedRegion,
        postcodes,
        cities,
        normalizedName,
        normalizedClass,
      ].some(isSpreadsheetFormula)
    ) {
      continue;
    }

    rows.push({
      row: record.row,
      name: normalizedName,
      country: normalizedCountry,
      region: normalizedRegion === "*" ? "" : normalizedRegion,
      postcodes: parseLocationList(postcodes, true),
      cities: parseLocationList(cities, true),
      rateBps,
      priority,
      compound,
      shipping,
      taxClass: normalizedClass,
    });
  }

  return { rows: errors.length === 0 ? rows : [], errors };
}

export type TaxRateCsvRecord = Readonly<{
  name: string;
  country: string;
  region?: string;
  postcodes?: ReadonlyArray<string>;
  cities?: ReadonlyArray<string>;
  rateBps: number;
  priority: number;
  compound?: boolean;
  shipping?: boolean;
  taxClass?: string;
}>;

function formatRateBps(rateBps: number) {
  if (!Number.isSafeInteger(rateBps) || rateBps < 0) {
    throw new TypeError("Tax rate must be a non-negative whole basis-point value.");
  }
  const whole = Math.floor(rateBps / 100);
  const fraction = rateBps % 100;
  if (fraction === 0) {
    return String(whole);
  }
  return `${whole}.${String(fraction).padStart(2, "0").replace(/0$/, "")}`;
}

function escapeCsv(value: string) {
  if (isSpreadsheetFormula(value)) {
    throw new TypeError(
      "Tax rate data beginning with a spreadsheet formula marker cannot be exported.",
    );
  }
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

/** Serialize published tax-rate records to the pinned WooCommerce CSV column order. */
export function serializeTaxRateCsv(rows: ReadonlyArray<TaxRateCsvRecord>): string {
  if (rows.length > TAX_RATE_CSV_MAX_ROWS) {
    throw new RangeError(`At most ${TAX_RATE_CSV_MAX_ROWS} tax rates can be exported at once.`);
  }
  const header = TAX_RATE_CSV_HEADERS.join(",");
  const records = rows.map((row) => {
    if (!Number.isSafeInteger(row.priority) || row.priority < 0) {
      throw new TypeError("Tax-rate priority must be a non-negative whole number.");
    }
    const country = row.country.trim().toUpperCase() || "*";
    if (!/^(?:[A-Z]{2}|\*)$/.test(country)) {
      throw new TypeError("Tax-rate country must be a two-letter code or wildcard.");
    }
    const taxClass = row.taxClass?.trim() ?? "";
    if (taxClass !== "" && !/^[a-z0-9][a-z0-9_-]*$/.test(taxClass)) {
      throw new TypeError("Tax-rate class must be a lowercase slug.");
    }
    const postcodeList = row.postcodes?.includes("*") ? [] : row.postcodes;
    const cityList = row.cities?.includes("*") ? [] : row.cities;
    const fields = [
      country,
      row.region?.trim() || "*",
      postcodeList?.join("; ") || "*",
      cityList?.join("; ") || "*",
      formatRateBps(row.rateBps),
      row.name,
      String(row.priority),
      row.compound ? "1" : "0",
      row.shipping === false ? "0" : "1",
      taxClass,
    ];
    return fields.map(escapeCsv).join(",");
  });
  const csv = [header, ...records].join("\n") + "\n";
  if (new TextEncoder().encode(csv).byteLength > TAX_RATE_CSV_MAX_BYTES) {
    throw new RangeError(`Exported tax rates exceed the ${TAX_RATE_CSV_MAX_BYTES}-byte CSV limit.`);
  }
  return csv;
}
