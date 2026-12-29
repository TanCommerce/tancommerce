import { z } from "zod";
import { addOnGroupSchema } from "./rules.ts";
import type { AddOnGroup } from "./rules.ts";

const envelope = z.strictObject({
  format: z.literal("tancommerce-product-add-ons"),
  version: z.literal(1),
  fields: z.unknown(),
});
const maxExportLength = 256_000;

/** Validate fields independently of the destination group's targeting and identity. */
export function validateAddOnFields(fields: unknown): AddOnGroup["fields"] {
  return addOnGroupSchema.parse({
    id: "interchange",
    name: "Interchange",
    scope: "global",
    fields,
  }).fields;
}

/** Export field definitions only. Store IDs and targeting remain at the destination. */
export function exportAddOnFields(fields: unknown): string {
  const result = JSON.stringify(
    {
      format: "tancommerce-product-add-ons",
      version: 1,
      fields: validateAddOnFields(fields),
    },
    null,
    2,
  );
  if (result.length > maxExportLength) {
    throw new Error("Add-on export exceeds the supported size.");
  }
  return result;
}

export function importAddOnFields(value: string): AddOnGroup["fields"] {
  if (value.length > maxExportLength) {
    throw new Error("Add-on import exceeds the supported size.");
  }
  const parsed = envelope.parse(JSON.parse(value));
  return validateAddOnFields(parsed.fields);
}

/** Require an explicit replacement when imported field keys overlap. */
export function mergeAddOnFields(
  existing: unknown,
  imported: unknown,
  mode: "append" | "replace",
): AddOnGroup["fields"] {
  const fields = validateAddOnFields(imported);
  if (mode !== "append" && mode !== "replace") {
    throw new Error("Invalid add-on import mode.");
  }
  if (mode === "replace") {
    return fields;
  }
  const previous =
    Array.isArray(existing) && existing.length === 0 ? [] : validateAddOnFields(existing);
  return validateAddOnFields([...previous, ...fields]);
}
