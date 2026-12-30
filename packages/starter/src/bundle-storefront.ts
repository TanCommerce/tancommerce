import { z } from "zod";

export type StorefrontBundle = {
  productId: string;
  layout?: "standard" | "tabular" | "grid";
  components: Array<{
    key: string;
    title: string;
    min: number;
    max: number;
    defaultQuantity: number;
    variants: Array<{ id: string; sku: string }>;
    variable?: {
      productId: string;
      attributes: Array<{ id: string; name: string; terms: Array<{ id: string; name: string }> }>;
    };
  }>;
};

const cartBundleLine = z.object({ quantity: z.int().positive(), key: z.string() });
export function bundleCartLine(configuration: unknown) {
  if (
    !configuration ||
    typeof configuration !== "object" ||
    !("product-bundles" in configuration)
  ) {
    return null;
  }
  const parsed = cartBundleLine.safeParse(configuration["product-bundles"]);
  return parsed.success
    ? { quantity: parsed.data.quantity, parent: parsed.data.key === "$parent" }
    : null;
}

export type BundleForm =
  | {
      mode: "add";
      productId: string;
      quantity: number;
      selection: Array<
        | { key: string; variantId: string; quantity: number }
        | { key: string; productId: string; attributeTermIds: Array<string>; quantity: number }
      >;
    }
  | { mode: "resize"; variantId: string; quantity: number }
  | { mode: "remove"; variantId: string };

function formId(value: FormDataEntryValue | null) {
  return typeof value === "string" && value.length > 0 && value.length <= 200 ? value : null;
}

export function parseBundleForm(form: FormData): BundleForm | null | undefined {
  const mode = form.get("bundleMode");
  if (mode === null) {
    return undefined;
  }
  if (form.getAll("bundleMode").length !== 1) {
    return null;
  }
  const raw = form.get("quantity");
  const quantity = typeof raw === "string" && /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
  const variantId = formId(form.get("variantId"));
  if (mode === "remove") {
    return variantId ? { mode, variantId } : null;
  }
  if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 1000) {
    return null;
  }
  if (mode === "resize") {
    return variantId ? { mode, variantId, quantity } : null;
  }
  const productId = formId(form.get("bundleProductId"));
  if (mode !== "add" || !productId) {
    return null;
  }
  const entries = [...form.entries()].filter(
    ([key]) => key.startsWith("bundleVariant:") || key.startsWith("bundleVariableProduct:"),
  );
  const counts = [...form.entries()].filter(([key]) => key.startsWith("bundleQuantity:"));
  const termFields = [...form.entries()].filter(([key]) => key.startsWith("bundleTerm:"));
  if (entries.length > 100 || counts.length !== entries.length || termFields.length > 1000) {
    return null;
  }
  const selection: Extract<BundleForm, { mode: "add" }>["selection"] = [];
  const seen = new Set<string>();
  const consumedTerms = new Set<string>();
  for (const [field, value] of entries) {
    const variable = field.startsWith("bundleVariableProduct:");
    const key = field.slice((variable ? "bundleVariableProduct:" : "bundleVariant:").length);
    const count = form.getAll("bundleQuantity:" + key);
    const variant = formId(value);
    if (
      !/^[a-zA-Z0-9_-]{1,80}$/.test(key) ||
      seen.has(key) ||
      !variant ||
      count.length !== 1 ||
      typeof count[0] !== "string" ||
      !/^\d+$/.test(count[0])
    ) {
      return null;
    }
    const units = Number(count[0]);
    if (!Number.isSafeInteger(units) || units > 1000) {
      return null;
    }
    seen.add(key);
    if (variable) {
      const terms = form.getAll("bundleTerm:" + key);
      if (
        !terms.length ||
        terms.length > 100 ||
        !terms.every((term): term is string => !!formId(term))
      ) {
        return null;
      }
      consumedTerms.add(key);
      selection.push({ key, productId: variant, attributeTermIds: terms, quantity: units });
    } else {
      selection.push({ key, variantId: variant, quantity: units });
    }
  }
  if (termFields.some(([field]) => !consumedTerms.has(field.slice("bundleTerm:".length)))) {
    return null;
  }
  return { mode, productId, quantity, selection };
}
