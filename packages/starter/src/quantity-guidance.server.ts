import { z } from "zod";
import { cmsCheckoutRequest } from "./checkout-host.ts";
import { orderQuantityGuidanceSchema, quantityGuidanceSchema } from "./quantity-guidance.ts";
import type { QuantityGuidance } from "./quantity-guidance.ts";

let enabled = false;

export function configureQuantityGuidance(value: boolean) {
  enabled = value;
}

const batchSchema = z.object({
  result: z.array(z.object({ variantId: z.string(), rule: quantityGuidanceSchema })),
});
const singleSchema = z.object({ result: quantityGuidanceSchema.nullable() });

async function loadLegacyGuidance(request: Request, ids: ReadonlyArray<string>) {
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
          const parsed = singleSchema.safeParse(await response.json());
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
  return result;
}

export async function loadQuantityGuidance(
  request: Request,
  variantIds: ReadonlyArray<string>,
): Promise<Record<string, QuantityGuidance>> {
  if (!enabled) {
    return {};
  }
  const ids = [...new Set(variantIds)].filter((id) => id.length > 0 && id.length <= 200);
  const result: Array<[string, QuantityGuidance]> = [];
  for (let offset = 0; offset < ids.length; offset += 100) {
    const batch = ids.slice(offset, offset + 100);
    try {
      const response = await cmsCheckoutRequest(request, "tancommerceGetQuantityRules", {
        variantIds: batch,
      });
      if (response.status === 404 || response.status === 405) {
        result.push(...(await loadLegacyGuidance(request, batch)));
        continue;
      }
      if (!response.ok) {
        continue;
      }
      const parsed = batchSchema.safeParse(await response.json());
      if (parsed.success) {
        const requested = new Set(batch);
        for (const { variantId, rule } of parsed.data.result) {
          if (requested.has(variantId)) {
            result.push([variantId, rule]);
          }
        }
      }
    } catch {
      // Guidance is advisory. Checkout still validates the current rules.
    }
  }
  return Object.fromEntries(result);
}

/** Advisory only. An unavailable rule must not bypass checkout validation. */
export async function loadOrderQuantityGuidance(request: Request) {
  if (!enabled) {
    return null;
  }
  try {
    const response = await cmsCheckoutRequest(request, "tancommerceGetOrderQuantityRule", {});
    if (!response.ok) {
      return null;
    }
    const parsed = z
      .object({ result: orderQuantityGuidanceSchema.nullable() })
      .safeParse(await response.json());
    return parsed.success ? parsed.data.result : null;
  } catch {
    return null;
  }
}
