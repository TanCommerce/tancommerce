import { z } from "zod";
import { validateAddOnFields } from "./interchange.ts";

const numeric = z.union([z.string().max(40), z.number().finite()]);
const optionSchema = z.strictObject({
  label: z.string().min(1).max(200),
  price: numeric.optional(),
  price_type: z.enum(["flat_fee", "quantity_based", "percentage_based"]).optional(),
  image: z.int().nonnegative().optional(),
  visibility: z.boolean().optional(),
});
const fieldSchema = z.strictObject({
  id: z.int().positive().optional(),
  name: z.string().min(1).max(200),
  type: z.enum([
    "multiple_choice",
    "checkbox",
    "custom_text",
    "custom_textarea",
    "file_upload",
    "custom_price",
    "input_multiplier",
    "heading",
    "datepicker",
  ]),
  title_format: z.enum(["label", "heading", "hide"]).optional(),
  default: numeric.optional(),
  description_enable: z.boolean().optional(),
  description: z.string().max(1000).optional(),
  placeholder_enable: z.boolean().optional(),
  placeholder: z.string().max(200).optional(),
  display: z.enum(["select", "radiobutton", "images"]).optional(),
  position: z.int().nonnegative().optional(),
  required: z.boolean().optional(),
  restrictions: z.boolean().optional(),
  restrictions_type: z
    .enum(["any_text", "only_letters", "only_numbers", "only_letters_numbers", "email"])
    .optional(),
  adjust_price: z.boolean().optional(),
  price_type: z.enum(["flat_fee", "quantity_based", "percentage_based"]).optional(),
  price: numeric.optional(),
  min: numeric.optional(),
  max: numeric.optional(),
  options: z.array(optionSchema).max(100).optional(),
});
const sourceSchema = z.array(fieldSchema).min(1).max(100);

function decimal(value: string | number | undefined, digits: number) {
  const text = String(value ?? "").trim();
  if (!text) {
    return 0;
  }
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text);
  if (!match || (match[3]?.length ?? 0) > digits) {
    throw new Error("Unsupported decimal precision.");
  }
  const amount =
    BigInt(match[2]) * 10n ** BigInt(digits) + BigInt((match[3] ?? "").padEnd(digits, "0") || "0");
  if (amount > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error("Amount exceeds the supported range.");
  }
  return Number(match[1] ? -amount : amount);
}

function whole(value: string | number | undefined, fallback: number) {
  if (value === undefined || value === "") {
    return fallback;
  }
  const text = String(value);
  if (!/^\d+$/.test(text) || !Number.isSafeInteger(Number(text))) {
    throw new Error("Expected a non-negative whole number.");
  }
  return Number(text);
}

/**
 * Convert an edit-context WooCommerce REST add-on array to validated field definitions.
 * Targeting and store identities are deliberately supplied by the destination.
 */
export function importWooAddOnFields(
  input: unknown,
  options: {
    currency: string;
    images?: Readonly<Record<string, string>>;
    uploadPolicy?: {
      maxBytes: number;
      mimeTypes: Array<"image/jpeg" | "image/png" | "application/pdf">;
    };
  },
) {
  const currency = z
    .string()
    .regex(/^[A-Z]{3}$/)
    .parse(options.currency);
  const digits =
    new Intl.NumberFormat("en-US", { style: "currency", currency }).resolvedOptions()
      .maximumFractionDigits ?? 2;
  const source = sourceSchema
    .parse(input)
    .map((field, index) => ({ field, index }))
    .sort(
      (a, b) => (a.field.position ?? a.index) - (b.field.position ?? b.index) || a.index - b.index,
    )
    .map(({ field }) => field);
  function price(
    value: string | number | undefined,
    type?: "flat_fee" | "quantity_based" | "percentage_based",
  ) {
    const amount = decimal(value, type === "percentage_based" ? 2 : digits);
    if (!amount) {
      return undefined;
    }
    if (!type) {
      throw new Error("A price type is required for nonzero prices.");
    }
    return {
      mode: { flat_fee: "flat", quantity_based: "quantity", percentage_based: "percentage" }[type],
      amount,
      currency,
    };
  }
  const ids = new Set<number>();
  const fields = source.map((field, index) => {
    if (field.id !== undefined && ids.has(field.id)) {
      throw new Error("Duplicate WooCommerce add-on ID.");
    }
    if (field.id !== undefined) {
      ids.add(field.id);
    }
    const key = field.id === undefined ? `woo-index-${index + 1}` : `woo-${field.id}`;
    const base = {
      key,
      label: field.name,
      titleStyle: field.title_format === "hide" ? "hidden" : (field.title_format ?? "label"),
      required: field.required ?? false,
      ...(field.description && field.description_enable !== false
        ? { description: field.description }
        : null),
    };
    const fieldPrice = price(field.price, field.price_type);
    if (
      field.adjust_price === false &&
      (fieldPrice || field.options?.some((option) => price(option.price, option.price_type)))
    ) {
      throw new Error("Disabled pricing with nonzero amounts requires manual review.");
    }
    if (field.restrictions === false && (decimal(field.min, 2) || decimal(field.max, 2))) {
      throw new Error("Disabled restrictions with nonzero limits requires manual review.");
    }
    const defaultValue = String(field.default ?? "");
    const min = field.type === "custom_price" ? 0 : whole(field.min, 0);
    switch (field.type) {
      case "multiple_choice":
      case "checkbox": {
        if (fieldPrice || min || whole(field.max, 0)) {
          throw new Error("Choice-level prices or limits require manual review.");
        }
        const choices = (field.options ?? []).map((option, optionIndex) => {
          const image = option.image ? options.images?.[String(option.image)] : undefined;
          if (option.image && !image) {
            throw new Error("Map every WooCommerce image ID to a destination media reference.");
          }
          const adjustment = price(option.price, option.price_type);
          return {
            key: `option-${optionIndex + 1}`,
            label: option.label,
            hidden: option.visibility === false,
            ...(image ? { image } : null),
            ...(adjustment ? { price: adjustment } : null),
          };
        });
        const defaultIndexes = defaultValue
          ? defaultValue.split(",").map((value) => whole(value.trim(), -1))
          : [];
        const defaults = defaultIndexes.map((i) => choices[i]?.key ?? "");
        if (
          defaults.some((value) => !value) ||
          (field.type === "multiple_choice" && defaults.length > 1)
        ) {
          throw new Error("Invalid default choice indexes.");
        }
        if (field.type === "checkbox") {
          return {
            key,
            label: field.name,
            ...(base.description ? { description: base.description } : null),
            titleStyle: base.titleStyle,
            required: base.required,
            type: "checkbox",
            options: choices,
            defaultOptions: defaults,
          };
        }
        return {
          ...base,
          type: "choice",
          options: choices,
          display: field.display === "radiobutton" ? "radio" : (field.display ?? "select"),
          ...(defaults[0] ? { defaultOption: defaults[0] } : null),
        };
      }
      case "heading":
        if (fieldPrice || defaultValue || min || whole(field.max, 0)) {
          throw new Error("Priced or constrained headings require manual review.");
        }
        return {
          key,
          label: field.name,
          type: "heading",
          ...(base.description ? { description: base.description } : null),
        };
      case "custom_text":
      case "custom_textarea": {
        if (min || defaultValue) {
          throw new Error("Text minimums and defaults require manual review.");
        }
        const maxLength = whole(field.max, 0) || 2000;
        const restriction = {
          any_text: "any",
          only_letters: "letters",
          only_numbers: "numbers",
          only_letters_numbers: "alphanumeric",
          email: "email",
        }[field.restrictions_type ?? "any_text"];
        return {
          ...base,
          type: "text",
          format: field.type === "custom_text" ? "short" : "long",
          restriction: field.restrictions === false ? "any" : restriction,
          maxLength,
          ...(field.placeholder && field.placeholder_enable !== false
            ? { placeholder: field.placeholder }
            : null),
          ...(fieldPrice ? { price: fieldPrice } : null),
        };
      }
      case "input_multiplier": {
        const minimum = min || 1;
        const maximum = whole(field.max, 0) || 1_000_000;
        const initial = whole(defaultValue, 0);
        return {
          ...base,
          type: "quantity",
          min: minimum,
          max: maximum,
          ...(initial ? { defaultQuantity: initial } : null),
          ...(fieldPrice ? { price: fieldPrice } : null),
        };
      }
      case "custom_price": {
        if (fieldPrice) {
          throw new Error("Additional pricing on customer prices requires manual review.");
        }
        const maxAmount = decimal(field.max, digits);
        if (maxAmount <= 0) {
          throw new Error("A positive customer price maximum is required.");
        }
        return {
          ...base,
          type: "customer-price",
          currency,
          minAmount: decimal(field.min, digits),
          maxAmount,
          ...(defaultValue ? { defaultAmount: decimal(defaultValue, digits) } : null),
        };
      }
      case "datepicker":
        if (min || whole(field.max, 0) || defaultValue) {
          throw new Error("Date constraints and defaults require manual review.");
        }
        return { ...base, type: "date", ...(fieldPrice ? { price: fieldPrice } : null) };
      case "file_upload":
        if (!options.uploadPolicy || defaultValue || min || whole(field.max, 0)) {
          throw new Error("Provide a destination upload policy and review file constraints.");
        }
        return {
          ...base,
          type: "file",
          ...options.uploadPolicy,
          ...(fieldPrice ? { price: fieldPrice } : null),
        };
      default:
        throw new Error("Unsupported WooCommerce add-on type.");
    }
  });
  return validateAddOnFields(fields);
}
