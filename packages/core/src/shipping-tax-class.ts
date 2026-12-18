import { z } from "zod";
import { isAdditionalTaxClassSlug } from "./tax-class.ts";

/** Saved values for the store-wide shipping tax class setting. */
export const storeShippingTaxClassValueSchema = z
  .string()
  .refine(
    (value) =>
      value === "inherit" ||
      value === "standard" ||
      (typeof value === "string" &&
        value.startsWith("class:") &&
        isAdditionalTaxClassSlug(value.slice("class:".length))),
    "Choose inherit, standard, or class:<published tax-class slug>.",
  );

export type CheckoutShippingTaxClass =
  | { mode: "none" }
  | { mode: "class"; slug: string }
  | { mode: "inherit"; classOrder: ReadonlyArray<string> };

/** Map the staff setting and active or removed class catalog to the checkout tax contract. */
export function shippingTaxClassPolicyFromSetting(input: {
  value: unknown;
  classOrder: ReadonlyArray<string>;
  publishedClassSlugs: ReadonlySet<string>;
  removedClassSlugs?: ReadonlySet<string>;
}): CheckoutShippingTaxClass {
  const parsed = storeShippingTaxClassValueSchema.safeParse(input.value);
  if (!parsed.success) {
    throw new TypeError("Store shipping tax-class setting is invalid");
  }
  if (parsed.data === "inherit") {
    return { mode: "inherit", classOrder: input.classOrder };
  }
  if (parsed.data === "standard") {
    return { mode: "class", slug: "" };
  }
  if (parsed.data.startsWith("class:")) {
    const slug = parsed.data.slice("class:".length);
    if (!input.publishedClassSlugs.has(slug) && !input.removedClassSlugs?.has(slug)) {
      throw new TypeError("Store shipping tax class is not published");
    }
    return { mode: "class", slug };
  }
  throw new TypeError("Store shipping tax class is invalid");
}
