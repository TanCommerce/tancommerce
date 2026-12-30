import { z } from "zod";

export type StorefrontBundle = {
  productId: string;
  layout?: "standard" | "tabular" | "grid";
  cartEditing?: boolean;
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

const cartBundleLine = z.object({
  quantity: z.int().positive(),
  key: z.string(),
  editable: z.boolean().optional(),
});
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
    ? {
        quantity: parsed.data.quantity,
        parent: parsed.data.key === "$parent",
        ...(parsed.data.editable ? { editable: true } : null),
      }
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
  | {
      mode: "edit";
      variantId: string;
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
  if ((mode !== "add" && mode !== "edit") || (mode === "add" ? !productId : !variantId)) {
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
  return mode === "edit"
    ? { mode, variantId: variantId!, quantity, selection }
    : { mode: "add", productId: productId!, quantity, selection };
}

/** Read only the shopper's own editable parent configuration from a cart response. */
export function editableBundleSelection(cart: unknown, productId: string, variantId: string) {
  const schema = z.object({
    result: z.object({
      items: z.array(
        z.object({
          productId: z.string(),
          variantId: z.string(),
          configuration: z.record(z.string(), z.json()).optional(),
        }),
      ),
    }),
  });
  const parsed = schema.safeParse(cart);
  const item = parsed.success
    ? parsed.data.result.items.find(
        (line) => line.productId === productId && line.variantId === variantId,
      )
    : undefined;
  const config = z
    .object({
      productId: z.string(),
      key: z.literal("$parent"),
      editable: z.literal(true),
      quantity: z.int().min(1).max(1000),
      selection: z.array(
        z.object({
          key: z.string(),
          variantId: z.string(),
          quantity: z.int().min(0).max(1000),
          attributeTermIds: z.array(z.string()).optional(),
        }),
      ),
    })
    .safeParse(item?.configuration?.["product-bundles"]);
  return config.success && config.data.productId === productId
    ? { variantId, quantity: config.data.quantity, selection: config.data.selection }
    : null;
}

export type EditableBundleSelection = NonNullable<ReturnType<typeof editableBundleSelection>>;
