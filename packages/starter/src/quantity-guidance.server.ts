import { z } from "zod";
import { cmsCheckoutRequest } from "./checkout-host.ts";
import { quantityGuidanceSchema } from "./quantity-guidance.ts";
import type { QuantityGuidance } from "./quantity-guidance.ts";

let enabled = false;

export function configureQuantityGuidance(value: boolean) {
  enabled = value;
}

export async function loadQuantityGuidance(
  request: Request,
  variantIds: ReadonlyArray<string>,
): Promise<Record<string, QuantityGuidance>> {
  if (!enabled) {
    return {};
  }
  const ids = [...new Set(variantIds)].slice(0, 100);
  const result: Array<[string, QuantityGuidance]> = [];
  for (let offset = 0; offset < ids.length; offset += 8) {
    const batch = await Promise.all(
      ids.slice(offset, offset + 8).map(async (id) => {
        try {
          const response = await cmsCheckoutRequest(request, "tancommerceGetQuantityRule", {
            variantId: id,
          });
          if (!response.ok) {
            return null;
          }
          const body: unknown = await response.json();
          const parsed = z.object({ result: quantityGuidanceSchema.nullable() }).safeParse(body);
          return parsed.success && parsed.data.result ? { id, rule: parsed.data.result } : null;
        } catch {
          return null;
        }
      }),
    );
    for (const entry of batch) {
      if (entry) {
        result.push([entry.id, entry.rule]);
      }
    }
  }
  return Object.fromEntries(result);
}
