import { z } from "zod";
import { addOnPriceDisplaySchema, formatAddOnDisplayPrice } from "./price-display.ts";

export const addOnUploadMimeTypes = ["image/jpeg", "image/png", "application/pdf"] as const;
export const addOnUploadId = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const key = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/);
const id = z.string().min(1).max(200);
const price = z.strictObject({
  mode: z.enum(["flat", "quantity", "percentage"]),
  // Percentage amounts are basis points. Other amounts are currency minor units.
  amount: z.int().safe(),
  currency: z.string().regex(/^[A-Z]{3}$/),
});
const option = z.strictObject({
  key,
  label: z.string().trim().min(1).max(200),
  hidden: z.boolean().default(false),
  image: z
    .string()
    .regex(/^\/api\/media\/[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/)
    .optional(),
  price: price.optional(),
});
const uniqueKeys = (values: ReadonlyArray<{ key: string }>) =>
  new Set(values.map((value) => value.key)).size === values.length;
const base = {
  key,
  label: z.string().trim().min(1).max(200),
  titleStyle: z.enum(["label", "heading", "hidden"]).default("label"),
  description: z.string().trim().max(1000).optional(),
  required: z.boolean().default(false),
};
const choices = z.array(option).min(1).max(100).refine(uniqueKeys);
const field = z.discriminatedUnion("type", [
  z.strictObject({
    ...base,
    type: z.literal("choice"),
    options: choices,
    defaultOption: key.optional(),
    display: z.enum(["select", "radio", "images"]).default("select"),
  }),
  z.strictObject({
    ...base,
    type: z.literal("checkbox"),
    options: choices,
    defaultOptions: z.array(key).max(100).default([]),
  }),
  z.strictObject({
    key,
    label: base.label,
    description: base.description,
    type: z.literal("heading"),
  }),
  z.strictObject({
    ...base,
    type: z.literal("file"),
    maxBytes: z
      .int()
      .positive()
      .max(5 * 1024 * 1024),
    mimeTypes: z
      .array(z.enum(addOnUploadMimeTypes))
      .min(1)
      .max(3)
      .refine((values) => new Set(values).size === values.length),
    price: price.optional(),
  }),
  z.strictObject({
    ...base,
    type: z.literal("customer-price"),
    currency: z.string().regex(/^[A-Z]{3}$/),
    minAmount: z.int().nonnegative().safe().default(0),
    maxAmount: z.int().nonnegative().safe(),
    defaultAmount: z.int().nonnegative().safe().optional(),
  }),
  z.strictObject({
    ...base,
    type: z.literal("quantity"),
    min: z.int().positive().max(1_000_000).default(1),
    max: z.int().positive().max(1_000_000).default(1_000_000),
    defaultQuantity: z.int().positive().max(1_000_000).optional(),
    price: price.optional(),
  }),
  z.strictObject({
    ...base,
    type: z.literal("date"),
    minDate: z.iso.date().optional(),
    maxDate: z.iso.date().optional(),
    price: price.optional(),
  }),
  z.strictObject({
    ...base,
    type: z.literal("text"),
    format: z.enum(["short", "long"]).default("short"),
    restriction: z.enum(["any", "letters", "numbers", "alphanumeric", "email"]).default("any"),
    placeholder: z.string().max(200).optional(),
    maxLength: z.int().min(1).max(2000).default(200),
    price: price.optional(),
  }),
]);
export const addOnGroupSchema = z
  .strictObject({
    id,
    name: z.string().trim().min(1).max(200),
    scope: z.enum(["global", "product"]),
    productId: id.optional(),
    categoryIds: z.array(id).max(100).default([]),
    excludeGlobal: z.boolean().default(false),
    enabled: z.boolean().default(false),
    position: z.int().nonnegative().safe().default(0),
    fields: z.array(field).min(1).max(100).refine(uniqueKeys),
  })
  .superRefine((group, ctx) => {
    for (const entry of group.fields) {
      if (entry.type === "choice" || entry.type === "checkbox") {
        if (
          entry.type === "choice" &&
          entry.display === "images" &&
          entry.options.some((option) => !option.hidden && !option.image)
        ) {
          ctx.addIssue({ code: "custom", message: "Image choices require CMS media references." });
        }
        const defaults =
          entry.type === "choice"
            ? entry.defaultOption
              ? [entry.defaultOption]
              : []
            : entry.defaultOptions;
        if (
          new Set(defaults).size !== defaults.length ||
          defaults.some(
            (key) => !entry.options.some((option) => option.key === key && !option.hidden),
          )
        ) {
          ctx.addIssue({ code: "custom", message: "Invalid default add-on option." });
        }
      }
      if (
        entry.type === "customer-price" &&
        (entry.minAmount > entry.maxAmount ||
          (entry.defaultAmount !== undefined &&
            (entry.defaultAmount < entry.minAmount || entry.defaultAmount > entry.maxAmount)))
      ) {
        ctx.addIssue({ code: "custom", message: "Invalid customer price range." });
      }
      if (
        entry.type === "quantity" &&
        (entry.min > entry.max ||
          (entry.defaultQuantity !== undefined &&
            (entry.defaultQuantity < entry.min || entry.defaultQuantity > entry.max)))
      ) {
        ctx.addIssue({ code: "custom", message: "Invalid quantity range." });
      }
      if (
        entry.type === "date" &&
        entry.minDate &&
        entry.maxDate &&
        entry.minDate > entry.maxDate
      ) {
        ctx.addIssue({ code: "custom", message: "Invalid date range." });
      }
    }
    if (
      (group.scope === "product") !== Boolean(group.productId) ||
      (group.scope === "product" && group.categoryIds.length > 0) ||
      (group.scope === "global" && group.excludeGlobal) ||
      new Set(group.categoryIds).size !== group.categoryIds.length
    ) {
      ctx.addIssue({ code: "custom", message: "Invalid group scope or targeting." });
    }
  });
export type AddOnGroup = z.output<typeof addOnGroupSchema>;
export const addOnSelectionsSchema = z
  .array(
    z.strictObject({
      groupId: id,
      fieldKey: key,
      value: z.union([z.string().max(2000), z.array(key).max(100)]),
    }),
  )
  .max(100);

/** Resolve published merchant configuration against server-owned product categories. */
export function applicableAddOnGroups(
  input: ReadonlyArray<AddOnGroup>,
  productId: string,
  categoryIds: ReadonlyArray<string>,
) {
  if (new Set(input.map(({ id: groupId }) => groupId)).size !== input.length) {
    throw new Error("Duplicate add-on group.");
  }
  const product = input.filter(
    (group) => group.enabled && group.scope === "product" && group.productId === productId,
  );
  if (product.length > 1) {
    throw new Error("Multiple product add-on groups are configured.");
  }
  const excludeGlobal = product[0]?.excludeGlobal === true;
  const global = excludeGlobal
    ? []
    : input.filter(
        (group) =>
          group.enabled &&
          group.scope === "global" &&
          (group.categoryIds.length === 0 ||
            group.categoryIds.some((category) => categoryIds.includes(category))),
      );
  return [...global, ...product].sort(
    (a, b) => a.position - b.position || a.id.localeCompare(b.id),
  );
}

/** Parse an explicitly permitted customer contribution without floating-point arithmetic. */
function customerPriceAmount(value: unknown, currency: string) {
  if (typeof value !== "string" || value.length > 32 || !/^\d+(?:\.\d+)?$/.test(value)) {
    throw new Error("Invalid customer price.");
  }
  const digits =
    new Intl.NumberFormat("en-US", { style: "currency", currency }).resolvedOptions()
      .maximumFractionDigits ?? 2;
  const [whole, fraction = ""] = value.split(".");
  if (fraction.length > digits) {
    throw new Error("Invalid customer price precision.");
  }
  const amount =
    BigInt(whole) * 10n ** BigInt(digits) + BigInt(fraction.padEnd(digits, "0") || "0");
  if (amount > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error("Invalid customer price amount.");
  }
  return amount;
}

function priceAmount(
  rule: z.output<typeof price> | undefined,
  baseUnit: number,
  quantity: number,
  currency: string,
) {
  if (!rule) {
    return 0n;
  }
  if (rule.currency !== currency) {
    throw new Error("Add-on currency does not match the product currency.");
  }
  const amount = BigInt(rule.amount);
  if (rule.mode === "flat") {
    return amount;
  }
  if (rule.mode === "quantity") {
    return amount * BigInt(quantity);
  }
  // Round half away from zero, once on the server-derived merchandise line.
  const numerator = BigInt(baseUnit) * BigInt(quantity) * amount;
  return numerator < 0n ? -((-numerator + 5000n) / 10_000n) : (numerator + 5000n) / 10_000n;
}

/** Validate shopper values and calculate the line adjustment from merchant prices. */
export function resolveAddOns(
  groups: ReadonlyArray<AddOnGroup>,
  input: unknown,
  line: { unitAmount: number; quantity: number; currency: string },
  verifiedUploads?: ReadonlyMap<string, { id: string; filename: string }>,
) {
  const selections = addOnSelectionsSchema.parse(input);
  if (
    !Number.isSafeInteger(line.unitAmount) ||
    line.unitAmount < 0 ||
    !Number.isSafeInteger(line.quantity) ||
    line.quantity < 1 ||
    !/^[A-Z]{3}$/.test(line.currency)
  ) {
    throw new Error("Invalid server product price or quantity.");
  }
  const selected = new Map(
    selections.map((selection) => [
      JSON.stringify([selection.groupId, selection.fieldKey]),
      selection.value,
    ]),
  );
  if (selected.size !== selections.length) {
    throw new Error("Duplicate add-on selection.");
  }
  const result: Array<{
    groupId: string;
    fieldKey: string;
    label: string;
    value: string | Array<string>;
  }> = [];
  let adjustment = 0n;
  for (const group of groups) {
    for (const field of group.fields) {
      if (field.type === "heading") {
        continue;
      }
      const key = JSON.stringify([group.id, field.key]);
      const value = selected.get(key);
      selected.delete(key);
      if (value === undefined || value === "" || (Array.isArray(value) && value.length === 0)) {
        if (field.required) {
          throw new Error("A required add-on is missing.");
        }
        continue;
      }
      if (field.type === "file") {
        const upload = verifiedUploads?.get(key);
        if (!addOnUploadId.safeParse(value).success || !upload || upload.id !== value) {
          throw new Error("Invalid or unavailable add-on upload.");
        }
        adjustment += priceAmount(field.price, line.unitAmount, line.quantity, line.currency);
        result.push({
          groupId: group.id,
          fieldKey: field.key,
          label: field.label,
          value: upload.id,
        });
      } else if (field.type === "customer-price") {
        if (field.currency !== line.currency) {
          throw new Error("Customer price currency does not match the product.");
        }
        const amount = customerPriceAmount(value, field.currency);
        if (amount < BigInt(field.minAmount) || amount > BigInt(field.maxAmount)) {
          throw new Error("Customer price is outside the permitted range.");
        }
        adjustment += amount;
        result.push({
          groupId: group.id,
          fieldKey: field.key,
          label: field.label,
          value: String(value),
        });
      } else if (field.type === "quantity") {
        if (typeof value !== "string" || !/^[1-9]\d{0,6}$/.test(value)) {
          throw new Error("Invalid add-on quantity.");
        }
        const quantity = Number(value);
        if (quantity < field.min || quantity > field.max) {
          throw new Error("Invalid add-on quantity.");
        }
        adjustment += priceAmount(field.price, line.unitAmount, line.quantity, line.currency);
        result.push({ groupId: group.id, fieldKey: field.key, label: field.label, value });
      } else if (field.type === "date") {
        const date = z.iso.date().safeParse(value);
        if (
          !date.success ||
          (field.minDate && date.data < field.minDate) ||
          (field.maxDate && date.data > field.maxDate)
        ) {
          throw new Error("Invalid add-on date.");
        }
        adjustment += priceAmount(field.price, line.unitAmount, line.quantity, line.currency);
        result.push({
          groupId: group.id,
          fieldKey: field.key,
          label: field.label,
          value: date.data,
        });
      } else if (field.type === "text") {
        if (
          typeof value !== "string" ||
          value.length > field.maxLength ||
          !Array.from(value).every((character) => {
            const code = character.codePointAt(0) ?? 0;
            return (code >= 32 && code !== 127) || code === 9 || code === 10 || code === 13;
          })
        ) {
          throw new Error("Invalid add-on text.");
        }
        const text = value.trim();
        if (!text) {
          if (field.required) {
            throw new Error("A required add-on is missing.");
          }
          continue;
        }
        if (
          (field.format === "short" && /[\r\n]/.test(text)) ||
          (field.restriction === "letters" && !/^\p{L}+$/u.test(text)) ||
          (field.restriction === "numbers" && !/^\p{N}+$/u.test(text)) ||
          (field.restriction === "alphanumeric" && !/^[\p{L}\p{N}]+$/u.test(text)) ||
          (field.restriction === "email" && !z.email().safeParse(text).success)
        ) {
          throw new Error("Invalid add-on text restriction.");
        }
        adjustment += priceAmount(field.price, line.unitAmount, line.quantity, line.currency);
        result.push({ groupId: group.id, fieldKey: field.key, label: field.label, value: text });
      } else {
        const values =
          field.type === "choice" && typeof value === "string"
            ? [value]
            : field.type === "checkbox" && Array.isArray(value)
              ? value
              : null;
        if (!values || new Set(values).size !== values.length) {
          throw new Error("Invalid add-on choice.");
        }
        const options = values.map((optionKey) =>
          field.options.find((option) => option.key === optionKey && !option.hidden),
        );
        if (options.some((option) => !option)) {
          throw new Error("Unknown or unavailable add-on option.");
        }
        for (const option of options) {
          if (option) {
            adjustment += priceAmount(option.price, line.unitAmount, line.quantity, line.currency);
          }
        }
        result.push({
          groupId: group.id,
          fieldKey: field.key,
          label: field.label,
          value: field.type === "choice" ? values[0] : values,
        });
      }
    }
  }
  if (selected.size) {
    throw new Error("Unknown add-on field.");
  }
  const total = BigInt(line.unitAmount) * BigInt(line.quantity) + adjustment;
  if (
    total < 0n ||
    total > BigInt(Number.MAX_SAFE_INTEGER) ||
    adjustment < BigInt(Number.MIN_SAFE_INTEGER) ||
    adjustment > BigInt(Number.MAX_SAFE_INTEGER)
  ) {
    throw new Error("Add-on price is outside the supported range.");
  }
  return { adjustment: Number(adjustment), lineTotal: Number(total), selections: result };
}

// Stored labels are display snapshots. Repricing always discards them and
// derives fresh labels from the merchant's current configuration.
const selectionSnapshotSchema = z
  .array(
    addOnSelectionsSchema.element.extend({
      label: z.string().min(1).max(200).optional(),
      displayValue: z.string().max(21_000).optional(),
      priceDisplay: addOnPriceDisplaySchema.optional(),
      uploadedFile: z.literal(true).optional(),
    }),
  )
  .max(100);

export function readAddOnPricingSelections(value: unknown) {
  const selections = selectionSnapshotSchema.parse(value);
  return selections.map(({ groupId, fieldKey, value }) => ({ groupId, fieldKey, value }));
}

/** Capture the labels in use when the server prices the selections. */
export function snapshotAddOnSelections(
  groups: ReadonlyArray<AddOnGroup>,
  selections: ReturnType<typeof resolveAddOns>["selections"],
  display?: {
    line: { unitAmount: number; quantity: number; currency: string };
    cart: boolean;
    order: boolean;
  },
  verifiedUploads?: ReadonlyMap<string, { id: string; filename: string }>,
) {
  return selectionSnapshotSchema.parse(
    selections.map((selection) => {
      const field = groups
        .find((group) => group.id === selection.groupId)
        ?.fields.find((field) => field.key === selection.fieldKey);
      const value = selection.value;
      const displayValue =
        field?.type === "file"
          ? (verifiedUploads?.get(JSON.stringify([selection.groupId, selection.fieldKey]))
              ?.filename ?? "Upload unavailable")
          : field && (field.type === "choice" || field.type === "checkbox")
            ? (Array.isArray(value) ? value : [value])
                .map((key) => field.options.find((option) => option.key === key)?.label ?? key)
                .join(", ")
            : Array.isArray(value)
              ? value.join(", ")
              : value;
      let priceDisplay: z.infer<typeof addOnPriceDisplaySchema> | undefined;
      if (display && (display.cart || display.order) && field) {
        const { unitAmount, quantity, currency } = display.line;
        let amount = 0n;
        if (field.type === "customer-price") {
          amount = customerPriceAmount(value, field.currency);
        } else if (field.type === "choice" || field.type === "checkbox") {
          for (const key of Array.isArray(value) ? value : [value]) {
            amount += priceAmount(
              field.options.find((option) => option.key === key)?.price,
              unitAmount,
              quantity,
              currency,
            );
          }
        } else if (
          field.type === "text" ||
          field.type === "date" ||
          field.type === "quantity" ||
          field.type === "file"
        ) {
          amount = priceAmount(field.price, unitAmount, quantity, currency);
        }
        if (amount < BigInt(Number.MIN_SAFE_INTEGER) || amount > BigInt(Number.MAX_SAFE_INTEGER)) {
          throw new Error("Add-on display price is outside the supported range.");
        }
        if (amount !== 0n) {
          priceDisplay = {
            amount: Number(amount),
            currency,
            cart: display.cart,
            order: display.order,
          };
        }
      }
      return {
        groupId: selection.groupId,
        fieldKey: selection.fieldKey,
        value,
        label: selection.label,
        displayValue,
        ...(field?.type === "file" &&
        verifiedUploads?.has(JSON.stringify([selection.groupId, selection.fieldKey]))
          ? { uploadedFile: true as const }
          : null),
        ...(priceDisplay ? { priceDisplay } : null),
      };
    }),
  );
}

/** Describe only validated purchased selections, without consulting current merchant settings. */
export function describeProductAddOnOrderLine(configuration: unknown) {
  const envelope = z.object({ "product-add-ons": z.unknown().optional() }).safeParse(configuration);
  if (!envelope.success || envelope.data["product-add-ons"] === undefined) {
    return [];
  }
  const selections = selectionSnapshotSchema.safeParse(envelope.data["product-add-ons"]);
  if (!selections.success) {
    return [{ label: "Product add-ons", value: "Details unavailable" }];
  }
  return selections.data.map(
    ({ groupId, fieldKey, label, value, displayValue, priceDisplay, uploadedFile }) => {
      const text = displayValue ?? (Array.isArray(value) ? value.join(", ") : value);
      return {
        label: label ?? fieldKey,
        value: priceDisplay?.order
          ? text + " (" + formatAddOnDisplayPrice(priceDisplay) + ")"
          : text,
        ...(uploadedFile
          ? { attachment: { extensionId: "product-add-ons" as const, groupId, fieldKey } }
          : null),
      };
    },
  );
}

/** Return an upload reference only from a server-captured file selection. */
export function purchasedAddOnUpload(value: unknown, groupId: string, fieldKey: string) {
  const parsed = selectionSnapshotSchema.safeParse(value);
  const selections = parsed.success ? parsed.data : [];
  const selection = selections.find(
    (entry) =>
      entry.groupId === groupId && entry.fieldKey === fieldKey && entry.uploadedFile === true,
  );
  return addOnUploadId.safeParse(selection?.value);
}
