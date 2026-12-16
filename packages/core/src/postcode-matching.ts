function normalizedPostcode(value: string): string {
  return value.trim().toUpperCase().replaceAll(/[\s-]/g, "");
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

function matchesRange(postcode: string, range: string, country: string): boolean {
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

/** Match WooCommerce-style exact, prefix wildcard, and range postcode rules. */
export function matchesPostcodeRule(
  postcodeValue: string,
  patternValue: string,
  countryValue: string,
) {
  const postcode = normalizedPostcode(postcodeValue);
  const pattern = normalizedPostcode(patternValue);
  const country = countryValue.trim().toUpperCase();
  if (!postcode || !pattern) {
    return false;
  }
  if (pattern.includes("...")) {
    return matchesRange(postcode, pattern, country);
  }
  if (pattern === postcode) {
    return true;
  }

  const wildcardPatterns = new Set<string>([`${postcode}*`]);
  for (let length = 0; length < postcode.length; length += 1) {
    wildcardPatterns.add(`${postcode.slice(0, length)}*`);
  }
  if (["US", "PR", "MN"].includes(country) && /^\d{9}$/.test(postcode)) {
    wildcardPatterns.add(postcode.slice(0, 5));
  }
  return wildcardPatterns.has(pattern);
}
