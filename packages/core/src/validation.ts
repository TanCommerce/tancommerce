import { CmsError } from "@tanstack/cms-core";
import type { CartItem, CheckoutDestination, CommerceValidationExtension } from "./types.ts";

export async function validateCommerce(
  extensions: Array<CommerceValidationExtension> | undefined,
  stage: "cart" | "checkout",
  items: Array<CartItem>,
  request: Request,
  destinations?: {
    checkoutDestination?: CheckoutDestination;
    billingDestination?: CheckoutDestination;
  },
) {
  const versions: Array<[string, string]> = [];
  const ids = new Set<string>();
  for (const extension of extensions ?? []) {
    if (!extension.id || ids.has(extension.id)) {
      throw new CmsError("Invalid validation extension configuration.", "INTERNAL");
    }
    ids.add(extension.id);
    const result = await extension.validate({
      stage,
      items: items.map((item) => ({ ...item })),
      request,
      ...destinations,
    });
    if (result.issues.length) {
      throw new CmsError(result.issues[0].message, "CONFLICT", {
        reason: result.issues[0].code,
        issues: result.issues,
      });
    }
    versions.push([extension.id, result.version]);
  }
  return versions;
}
