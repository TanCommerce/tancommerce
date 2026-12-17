import type { TaxDestination } from "tancommerce";

function normalizedLocationPart(value: string | undefined, kind: "code" | "postcode" | "text") {
  const normalized = value?.trim() ?? "";
  if (kind === "code") {
    return normalized.toUpperCase();
  }
  if (kind === "postcode") {
    return normalized.toUpperCase().replaceAll(/[\s-]/g, "");
  }
  return normalized.toLowerCase();
}

/** Compare fully configured tax locations conservatively before reusing base-inclusive prices. */
export function sameTaxDestination(
  left: TaxDestination | undefined,
  right: TaxDestination | undefined,
): boolean {
  if (!left || !right) {
    return false;
  }
  return (
    normalizedLocationPart(left.country, "code") ===
      normalizedLocationPart(right.country, "code") &&
    normalizedLocationPart(left.region, "code") === normalizedLocationPart(right.region, "code") &&
    normalizedLocationPart(left.postcode, "postcode") ===
      normalizedLocationPart(right.postcode, "postcode") &&
    normalizedLocationPart(left.city, "text") === normalizedLocationPart(right.city, "text")
  );
}
