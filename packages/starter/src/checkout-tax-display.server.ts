import {
  loadPublishedTaxRateDisplayNames,
  loadStoreCheckoutTaxPolicy,
  loadStorePriceDisplaySuffix as loadCoreStorePriceDisplaySuffix,
} from "tancommerce";
import { buildCheckoutTaxDisplayLines } from "./tax-display.tsx";
import type { CheckoutTaxBreakdownForDisplay } from "./tax-display.tsx";

export async function loadStorePriceDisplaySuffix(): Promise<string> {
  return loadCoreStorePriceDisplaySuffix();
}

export async function loadCheckoutTaxPresentation(input: {
  total: number;
  breakdown?: CheckoutTaxBreakdownForDisplay;
}) {
  const policy = await loadStoreCheckoutTaxPolicy();
  let names: Array<{ rateId: string; name: string }> = [];
  if (policy.taxTotalDisplay === "itemized" && input.breakdown) {
    const ids = [
      ...input.breakdown.lines.flatMap(({ taxes }) => taxes.map(({ rateId }) => rateId)),
      ...input.breakdown.shipping.taxes.map(({ rateId }) => rateId),
    ];
    try {
      names = await loadPublishedTaxRateDisplayNames(ids);
    } catch {
      // The trusted quote total remains usable when optional labels are unavailable.
    }
  }

  return {
    priceDisplaySuffix: policy.priceDisplaySuffix,
    taxTotalDisplay: policy.taxTotalDisplay,
    taxDisplayLines: buildCheckoutTaxDisplayLines({
      total: input.total,
      display: policy.taxTotalDisplay,
      ...(input.breakdown ? { breakdown: input.breakdown } : null),
      names,
    }),
  };
}
