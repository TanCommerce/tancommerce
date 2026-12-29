import { z } from "zod";
import {
  addOnPriceDisplaySchema,
  formatAddOnDisplayPrice,
} from "./product-add-on-price-display.ts";

const key = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/);
const id = z.string().min(1).max(200);
const price = z.object({
  mode: z.enum(["flat", "quantity", "percentage"]),
  amount: z.int().safe(),
  currency: z.string().regex(/^[A-Z]{3}$/),
});
const option = z.object({
  key,
  label: z.string().min(1).max(200),
  image: z
    .string()
    .regex(/^\/api\/media\/[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/)
    .optional(),
  price: price.optional(),
});
const descriptionTag = z.enum(["p", "br", "strong", "em", "b", "i", "ul", "ol", "li", "code", "a"]);
export type AddOnDescriptionNode =
  | { type: "text"; text: string }
  | {
      type: "element";
      tag: z.infer<typeof descriptionTag>;
      href?: string;
      children: Array<AddOnDescriptionNode>;
    };
const descriptionNode: z.ZodType<AddOnDescriptionNode> = z.lazy(() =>
  z.discriminatedUnion("type", [
    z.object({ type: z.literal("text"), text: z.string().max(1000) }),
    z.object({
      type: z.literal("element"),
      tag: descriptionTag,
      href: z.string().max(1000).optional(),
      children: z.array(descriptionNode).max(200),
    }),
  ]),
);

const base = {
  key,
  label: z.string().min(1).max(200),
  titleStyle: z.enum(["label", "heading", "hidden"]).default("label"),
  description: z.string().max(1000).optional(),
  descriptionContent: z.array(descriptionNode).max(200).optional(),
  required: z.boolean(),
};
const field = z.discriminatedUnion("type", [
  z.object({
    ...base,
    type: z.literal("choice"),
    options: z.array(option).max(100),
    defaultOption: key.optional(),
    display: z.enum(["select", "radio", "images"]).default("select"),
  }),
  z.object({
    ...base,
    type: z.literal("checkbox"),
    options: z.array(option).max(100),
    defaultOptions: z.array(key).max(100).default([]),
  }),
  z.object({
    key,
    label: base.label,
    description: base.description,
    descriptionContent: base.descriptionContent,
    type: z.literal("heading"),
  }),
  z.object({
    ...base,
    type: z.literal("file"),
    maxBytes: z
      .int()
      .positive()
      .max(5 * 1024 * 1024),
    mimeTypes: z
      .array(z.enum(["image/jpeg", "image/png", "application/pdf"]))
      .min(1)
      .max(3),
    price: price.optional(),
  }),
  z.object({
    ...base,
    type: z.literal("customer-price"),
    currency: z.string().regex(/^[A-Z]{3}$/),
    minAmount: z.int().nonnegative().safe(),
    maxAmount: z.int().nonnegative().safe(),
    defaultAmount: z.int().nonnegative().safe().optional(),
  }),
  z.object({
    ...base,
    type: z.literal("quantity"),
    min: z.int().positive().max(1_000_000),
    max: z.int().positive().max(1_000_000),
    defaultQuantity: z.int().positive().max(1_000_000).optional(),
    price: price.optional(),
  }),
  z.object({
    ...base,
    type: z.literal("date"),
    minDate: z.iso.date().optional(),
    maxDate: z.iso.date().optional(),
    price: price.optional(),
  }),
  z.object({
    ...base,
    type: z.literal("text"),
    format: z.enum(["short", "long"]).default("short"),
    restriction: z.enum(["any", "letters", "numbers", "alphanumeric", "email"]).default("any"),
    placeholder: z.string().max(200).optional(),
    maxLength: z.int().min(1).max(2000),
    price: price.optional(),
  }),
]);
export const productAddOnGroupsSchema = z
  .array(z.object({ id, position: z.int().nonnegative(), fields: z.array(field).max(100) }))
  .max(100);
export type ProductAddOnGroups = z.infer<typeof productAddOnGroupsSchema>;

export function addOnFieldName(
  type: "choice" | "checkbox" | "text" | "date" | "quantity" | "customer-price" | "file",
  groupId: string,
  fieldKey: string,
) {
  return "addOn:" + type + ":" + JSON.stringify([groupId, fieldKey]);
}

/** Parse the form only. The commerce operation validates all selections and prices. */
export function parseAddOnForm(form: FormData): Array<{
  groupId: string;
  fieldKey: string;
  value: string | Array<string>;
}> | null {
  const values = new Map<
    string,
    {
      type: "choice" | "checkbox" | "text" | "date" | "quantity" | "customer-price" | "file";
      groupId: string;
      fieldKey: string;
      values: Array<string>;
    }
  >();
  for (const [name, value] of form.entries()) {
    if (!name.startsWith("addOn:")) {
      continue;
    }
    const match = /^addOn:(choice|checkbox|text|date|quantity|customer-price|file):(.+)$/.exec(
      name,
    );
    if (!match || typeof value !== "string" || value.length > 2000 || values.size >= 100) {
      return null;
    }
    let identity: unknown;
    try {
      identity = JSON.parse(match[2]);
    } catch {
      return null;
    }
    const parsed = z.tuple([id, key]).safeParse(identity);
    if (!parsed.success) {
      return null;
    }
    const [groupId, fieldKey] = parsed.data;
    const type = z
      .enum(["choice", "checkbox", "text", "date", "quantity", "customer-price", "file"])
      .parse(match[1]);
    const identityKey = JSON.stringify(parsed.data);
    const entry = values.get(identityKey);
    if (
      entry &&
      (entry.type !== "checkbox" ||
        type !== "checkbox" ||
        entry.values.length >= 100 ||
        entry.values.includes(value))
    ) {
      return null;
    }
    if (entry) {
      entry.values.push(value);
    } else {
      values.set(identityKey, { type, groupId, fieldKey, values: [value] });
    }
  }
  return [...values.values()].flatMap(({ type, groupId, fieldKey, values: selected }) =>
    selected.every((value) => value === "")
      ? []
      : [
          {
            groupId,
            fieldKey,
            value: type === "checkbox" ? selected : selected[0],
          },
        ],
  );
}

const selections = z
  .array(
    z.object({
      groupId: id,
      fieldKey: key,
      value: z.union([z.string().max(2000), z.array(key).max(100)]),
      label: z.string().min(1).max(200).optional(),
      displayValue: z.string().max(21_000).optional(),
      priceDisplay: addOnPriceDisplaySchema.optional(),
    }),
  )
  .max(100);

/** Read only this extension's validated selections from a private cart or quote. */
export function productAddOnSelectionLines(
  configuration: unknown,
): Array<{ key: string; text: string }> {
  if (
    !configuration ||
    typeof configuration !== "object" ||
    !("product-add-ons" in configuration)
  ) {
    return [];
  }
  const parsed = selections.safeParse(configuration["product-add-ons"]);
  if (!parsed.success) {
    return [];
  }
  return parsed.data.map(({ groupId, fieldKey, value, label, displayValue, priceDisplay }) => ({
    key: JSON.stringify([groupId, fieldKey]),
    text:
      (label ?? fieldKey) +
      " · " +
      (displayValue ?? (Array.isArray(value) ? value.join(", ") : value)) +
      (priceDisplay?.cart ? " (" + formatAddOnDisplayPrice(priceDisplay) + ")" : ""),
  }));
}
