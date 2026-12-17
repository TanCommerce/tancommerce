/** Tax-class keys are canonical lowercase slugs; the empty string is the standard class. */
export function isCanonicalTaxClass(value: unknown): value is string {
  return typeof value === "string" && (value === "" || /^[a-z0-9][a-z0-9_-]*$/.test(value));
}

/** Additional classes cannot reuse the reserved empty standard class or its slug. */
export function isAdditionalTaxClassSlug(value: unknown): value is string {
  return typeof value === "string" && value !== "standard" && /^[a-z0-9][a-z0-9_-]*$/.test(value);
}
