import { cmsCheckoutRequest } from "./checkout-host.ts";
import { productAddOnGroupsSchema } from "./product-add-ons.ts";
import type { ProductAddOnGroups } from "./product-add-ons.ts";

let enabled = false;

export function configureProductAddOns(value: boolean) {
  enabled = value;
}

export async function loadProductAddOns(
  request: Request,
  productId: string,
): Promise<ProductAddOnGroups | null> {
  if (!enabled) {
    return [];
  }
  try {
    const response = await cmsCheckoutRequest(request, "tancommerceGetProductAddOns", {
      productId,
    });
    if (!response.ok) {
      return null;
    }
    const result = zResult.safeParse(await response.json());
    return result.success ? result.data.result : null;
  } catch {
    return null;
  }
}

import { z } from "zod";
const zResult = z.object({ result: productAddOnGroupsSchema });
