/** A trusted tax-rate row supplied to the pure matcher. */
export type TaxRateCandidate = Readonly<{
  id: number | string;
  country: string;
  region?: string;
  postcodes?: ReadonlyArray<string>;
  cities?: ReadonlyArray<string>;
  taxClass?: string;
  priority: number;
  rateBps: number;
  compound?: boolean;
  shipping?: boolean;
}>;

/** A destination whose tax address has already been selected by the host. */
export type TaxDestination = Readonly<{
  country: string;
  region?: string;
  postcode?: string;
  city?: string;
}>;

/** A matched, ordered rate that can be passed to line-tax arithmetic. */
export type MatchedTaxRate = Readonly<{
  id: number | string;
  priority: number;
  rateBps: number;
  taxClass: string;
  compound: boolean;
  shipping: boolean;
}>;

type NormalizedCandidate = MatchedTaxRate & {
  country: string;
  region: string;
  postcodes: ReadonlyArray<string>;
  cities: ReadonlyArray<string>;
};

function normalizedCode(value: string | undefined): string {
  return value?.trim().toUpperCase() ?? "";
}

function normalizedPostcode(value: string | undefined): string {
  return normalizedCode(value).replaceAll(/[\s-]/g, "");
}

function normalizedTaxClass(value: unknown, field: string): string {
  if (value === undefined) {
    return "";
  }
  if (typeof value !== "string" || (value !== "" && !/^[a-z0-9][a-z0-9_-]*$/.test(value))) {
    throw new TypeError(
      `${field} must be an empty standard class or a canonical lowercase tax-class slug`,
    );
  }
  return value;
}

function normalizedLocationCodes(
  value: unknown,
  field: string,
  normalize: (code: string) => string,
): ReadonlyArray<string> {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new TypeError(`${field} must be an array of location codes`);
  }
  return value.map((candidate: unknown) => {
    if (typeof candidate !== "string" || candidate.trim() === "") {
      throw new TypeError(`${field} entries must be non-empty strings`);
    }
    return normalize(candidate);
  });
}

function stableIdKey(id: number | string): { numeric?: bigint; text: string } {
  if (typeof id === "number") {
    if (!Number.isSafeInteger(id) || id < 1) {
      throw new RangeError("Tax rate id must be a positive safe integer");
    }
    return { numeric: BigInt(id), text: String(id) };
  }
  if (typeof id !== "string" || id.trim() === "") {
    throw new TypeError("Tax rate id must be a non-empty string or positive integer");
  }
  const text = id.trim();
  return { numeric: /^\d+$/.test(text) ? BigInt(text) : undefined, text };
}

function compareIds(left: number | string, right: number | string): number {
  const leftKey = stableIdKey(left);
  const rightKey = stableIdKey(right);
  if (leftKey.numeric !== undefined && rightKey.numeric !== undefined) {
    return leftKey.numeric < rightKey.numeric ? -1 : leftKey.numeric > rightKey.numeric ? 1 : 0;
  }
  return leftKey.text < rightKey.text ? -1 : leftKey.text > rightKey.text ? 1 : 0;
}

function numericPostcode(value: string): string {
  let numeric = "";
  for (const character of value) {
    if (/^[0-9]$/.test(character)) {
      numeric += character.padStart(2, "0");
    } else if (/^[A-Z]$/.test(character)) {
      numeric += String(character.charCodeAt(0) - 64).padStart(2, "0");
    } else {
      numeric += "00";
    }
  }
  return numeric;
}

function postcodeMatchesRange(postcode: string, range: string, country: string): boolean {
  const parts = range.split("...");
  if (parts.length !== 2) {
    return false;
  }
  const [rawMinimum, rawMaximum] = parts;
  if (!rawMinimum || !rawMaximum) {
    return false;
  }
  const minimum = normalizedPostcode(rawMinimum);
  const maximum = normalizedPostcode(rawMaximum);
  if (!minimum || !maximum) {
    return false;
  }

  if (/^\d+$/.test(minimum) && /^\d+$/.test(maximum)) {
    const maximumValue = BigInt(maximum);
    const compare =
      ["US", "PR", "MN"].includes(country) && /^\d{9}$/.test(postcode) && maximumValue < 100_000n
        ? postcode.slice(0, 5)
        : postcode;
    if (!/^\d+$/.test(compare)) {
      return false;
    }
    const compareValue = BigInt(compare);
    return compareValue >= BigInt(minimum) && compareValue <= maximumValue;
  }

  const compareValue = numericPostcode(postcode);
  const compareLength = compareValue.length;
  const minimumValue = numericPostcode(minimum).padStart(compareLength, "0");
  const maximumValue = numericPostcode(maximum).padStart(compareLength, "0");
  return compareValue >= minimumValue && compareValue <= maximumValue;
}

function postcodeMatches(postcode: string, pattern: string, country: string): boolean {
  if (pattern.includes("...")) {
    return postcodeMatchesRange(postcode, pattern, country);
  }
  const normalizedPattern = normalizedPostcode(pattern);
  if (!normalizedPattern) {
    return false;
  }
  if (normalizedPattern === postcode) {
    return true;
  }

  const wildcardPatterns = new Set<string>([`${postcode}*`]);
  for (let length = 0; length < postcode.length; length += 1) {
    wildcardPatterns.add(`${postcode.slice(0, length)}*`);
  }
  if (["US", "PR", "MN"].includes(country) && /^\d{9}$/.test(postcode)) {
    wildcardPatterns.add(postcode.slice(0, 5));
  }
  return wildcardPatterns.has(normalizedPattern);
}

function normalizeCandidate(candidate: TaxRateCandidate, index: number): NormalizedCandidate {
  if (typeof candidate !== "object" || candidate === null) {
    throw new TypeError(`Tax rate at index ${index} must be an object`);
  }
  const input = candidate;
  const idKey = stableIdKey(input.id);
  const id = typeof input.id === "string" ? idKey.text : input.id;
  if (typeof input.country !== "string") {
    throw new TypeError(`Tax rate at index ${index} must include a country code`);
  }
  if (!Number.isSafeInteger(input.priority) || input.priority < 0) {
    throw new RangeError(`Tax rate at index ${index} priority must be a non-negative safe integer`);
  }
  if (!Number.isSafeInteger(input.rateBps) || input.rateBps < 0) {
    throw new RangeError(`Tax rate at index ${index} rateBps must be a non-negative safe integer`);
  }
  if (input.compound !== undefined && typeof input.compound !== "boolean") {
    throw new TypeError(`Tax rate at index ${index} compound must be a boolean`);
  }
  if (input.shipping !== undefined && typeof input.shipping !== "boolean") {
    throw new TypeError(`Tax rate at index ${index} shipping must be a boolean`);
  }
  if (input.region !== undefined && typeof input.region !== "string") {
    throw new TypeError(`Tax rate at index ${index} region must be a string`);
  }

  const postcodes = normalizedLocationCodes(
    input.postcodes,
    `Tax rate at index ${index} postcodes`,
    normalizedPostcode,
  );
  const cities = normalizedLocationCodes(
    input.cities,
    `Tax rate at index ${index} cities`,
    normalizedCode,
  );
  const taxClass = normalizedTaxClass(input.taxClass, `Tax rate at index ${index} taxClass`);
  return {
    id,
    country: normalizedCode(input.country),
    region: normalizedCode(input.region),
    postcodes,
    cities: cities.map(normalizedCode),
    taxClass,
    priority: input.priority,
    rateBps: input.rateBps,
    compound: input.compound ?? false,
    shipping: input.shipping ?? true,
  };
}

function candidateMatchCounts(
  candidate: NormalizedCandidate,
  country: string,
  region: string,
  postcode: string,
  city: string,
  taxClass: string,
): { postcodeCount: number; cityCount: number } | undefined {
  if (candidate.country !== "" && candidate.country !== country) {
    return undefined;
  }
  if (candidate.region !== "" && candidate.region !== region) {
    return undefined;
  }
  if (candidate.taxClass !== taxClass) {
    return undefined;
  }

  if (candidate.postcodes.length > 0) {
    const matchingPostcodes = postcode
      ? candidate.postcodes.filter((pattern) => postcodeMatches(postcode, pattern, country)).length
      : 0;
    if (matchingPostcodes === 0) {
      return undefined;
    }
    const matchingCities = candidate.cities.filter(
      (candidateCity) => candidateCity === city,
    ).length;
    if (candidate.cities.length > 0 && matchingCities === 0) {
      return undefined;
    }
    const joinedRows =
      matchingPostcodes *
      (candidate.cities.length > 0 ? matchingCities : candidate.postcodes.length);
    return { postcodeCount: joinedRows, cityCount: joinedRows };
  }
  if (candidate.cities.length > 0) {
    const matchingCities = candidate.cities.filter(
      (candidateCity) => candidateCity === city,
    ).length;
    if (matchingCities === 0) {
      return undefined;
    }
    const joinedRows = matchingCities * candidate.cities.length;
    return { postcodeCount: joinedRows, cityCount: joinedRows };
  }
  return { postcodeCount: 0, cityCount: 0 };
}

/**
 * Select trusted, already-loaded tax-rate rows for a host-selected destination.
 *
 * This matches the pinned WooCommerce 11.3.2 fixtures for exact country/region and city matching,
 * exact and trailing-wildcard postcodes, numeric/alphanumeric ranges, specificity ordering, and one
 * selected rate per priority. Postcodes are uppercased and spaces/hyphens removed; only the US/PR/MN
 * ZIP+4 range exception is implemented, not all country-specific WooCommerce formatting/validation.
 * Tax classes must already be canonical lowercase slugs (the standard class is the empty string).
 * The helper does not load CMS documents, choose a taxable address, or apply jurisdictional rules.
 */
export function matchTaxRates(input: {
  rates: ReadonlyArray<TaxRateCandidate>;
  destination: TaxDestination;
  taxClass?: string;
}): ReadonlyArray<MatchedTaxRate> {
  if (typeof input !== "object" || input === null) {
    throw new TypeError("Tax-rate match input must be an object");
  }
  if (!Array.isArray(input.rates)) {
    throw new TypeError("Tax rates must be provided as an array");
  }
  if (typeof input.destination !== "object" || input.destination === null) {
    throw new TypeError("Tax destination must be an object");
  }
  const destination = input.destination;
  if (typeof destination.country !== "string") {
    throw new TypeError("Tax destination must include a country code");
  }
  for (const [field, value] of Object.entries({
    region: destination.region,
    postcode: destination.postcode,
    city: destination.city,
  })) {
    if (value !== undefined && typeof value !== "string") {
      throw new TypeError(`Tax destination ${field} must be a string`);
    }
  }

  const country = normalizedCode(destination.country);
  if (!country) {
    return [];
  }
  const region = normalizedCode(destination.region);
  const postcode = normalizedPostcode(destination.postcode);
  const city = normalizedCode(destination.city);
  const taxClass = normalizedTaxClass(input.taxClass, "taxClass");
  const rates = input.rates.map(normalizeCandidate);
  const ids = new Set<string>();
  for (const rate of rates) {
    const idKey = stableIdKey(rate.id);
    const key = idKey.numeric === undefined ? `text:${idKey.text}` : `number:${idKey.numeric}`;
    if (ids.has(key)) {
      throw new Error(`Tax rate ids must be unique: ${rate.id}`);
    }
    ids.add(key);
  }

  const matchingRates = rates.flatMap((rate) => {
    const counts = candidateMatchCounts(rate, country, region, postcode, city, taxClass);
    return counts ? [{ rate, ...counts }] : [];
  });
  matchingRates.sort((left, right) => {
    if (left.rate.priority !== right.rate.priority) {
      return left.rate.priority - right.rate.priority;
    }
    if (left.rate.country !== right.rate.country) {
      if (!left.rate.country) {
        return 1;
      }
      if (!right.rate.country) {
        return -1;
      }
      return left.rate.country < right.rate.country ? -1 : 1;
    }
    if (left.rate.region !== right.rate.region) {
      if (!left.rate.region) {
        return 1;
      }
      if (!right.rate.region) {
        return -1;
      }
      return left.rate.region < right.rate.region ? -1 : 1;
    }
    if (left.postcodeCount !== right.postcodeCount) {
      return right.postcodeCount - left.postcodeCount;
    }
    if (left.cityCount !== right.cityCount) {
      return right.cityCount - left.cityCount;
    }
    return compareIds(left.rate.id, right.rate.id);
  });

  const selected: Array<MatchedTaxRate> = [];
  const selectedPriorities = new Set<number>();
  for (const { rate } of matchingRates) {
    if (selectedPriorities.has(rate.priority)) {
      continue;
    }
    selectedPriorities.add(rate.priority);
    selected.push({
      id: rate.id,
      priority: rate.priority,
      rateBps: rate.rateBps,
      taxClass: rate.taxClass,
      compound: rate.compound,
      shipping: rate.shipping,
    });
  }
  return selected;
}

/** Select the WooCommerce-style matched rates that are also marked for shipping tax. */
export function matchShippingTaxRates(input: {
  rates: ReadonlyArray<TaxRateCandidate>;
  destination: TaxDestination;
  taxClass?: string;
}): ReadonlyArray<MatchedTaxRate> {
  return matchTaxRates(input).filter((rate) => rate.shipping);
}
