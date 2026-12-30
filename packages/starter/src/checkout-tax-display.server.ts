import { hasDynamicPriceDisplaySuffix } from "./tax-price-suffix.ts";
import {
  calculateLineTax,
  displayCatalogTaxPrice,
  loadPublishedProductTaxProfiles,
  loadTaxClassRegistry,
  loadPublishedTaxRateCandidates,
  loadPublishedTaxRateDisplayNames,
  loadStoreCheckoutTaxPolicy,
  loadStorePriceDisplaySuffix as loadCoreStorePriceDisplaySuffix,
} from "tancommerce";
import type { PublishedProductTaxProfile } from "tancommerce";
import { buildCheckoutTaxPriceDisplay, buildCheckoutTaxDisplayLines } from "./tax-display.tsx";
import type { CheckoutFeeForDisplay, CheckoutTaxBreakdownForDisplay } from "./tax-display.tsx";

export async function loadStorePriceDisplaySuffix(): Promise<string> {
  return loadCoreStorePriceDisplaySuffix();
}

export async function loadCheckoutTaxPresentation(input: {
  total: number;
  totalDiscount: number;
  priceBasis?: "inclusive" | "exclusive";
  items: ReadonlyArray<{
    variantId: string;
    productId?: string;
    unitAmount: number;
    lineAdjustment?: number;
    quantity: number;
    discount: number;
  }>;
  shippingAmount: number;
  fees?: ReadonlyArray<CheckoutFeeForDisplay>;
  shippingDestination?: { country: string; region?: string; postcode?: string; city?: string };
  billingDestination?: { country: string; region?: string; postcode?: string; city?: string };
  breakdown?: CheckoutTaxBreakdownForDisplay;
}) {
  const storedPolicy = await loadStoreCheckoutTaxPolicy();
  const policy = storedPolicy.enabled
    ? storedPolicy
    : {
        ...storedPolicy,
        priceBasis: "exclusive" as const,
        taxDisplayCart: "exclusive" as const,
        priceDisplaySuffix: "",
      };
  let names: Array<{ rateId: string; name: string }> = [];
  if (policy.taxTotalDisplay === "itemized" && input.breakdown) {
    const ids = [
      ...input.breakdown.lines.flatMap(({ taxes }) => taxes.map(({ rateId }) => rateId)),
      ...input.breakdown.shipping.taxes.map(({ rateId }) => rateId),
      ...(input.fees ?? []).flatMap((fee) => fee.taxes.map(({ rateId }) => rateId)),
    ];
    try {
      names = await loadPublishedTaxRateDisplayNames(ids);
    } catch {
      // The trusted quote total remains usable when optional labels are unavailable.
    }
  }

  const priceBasis = input.breakdown
    ? (input.breakdown.priceBasis ?? "exclusive")
    : (input.priceBasis ?? policy.priceBasis);
  const selectedTaxDestination =
    policy.calculationBasedOn === "base"
      ? policy.shopTaxAddress
      : policy.calculationBasedOn === "billing"
        ? input.billingDestination
        : input.shippingDestination;
  const items = input.items.map((item) => {
    const original =
      BigInt(item.unitAmount) * BigInt(item.quantity) + BigInt(item.lineAdjustment ?? 0);
    const discount = BigInt(item.discount);
    const discounted = original - discount;
    if (
      original < 0n ||
      original > BigInt(Number.MAX_SAFE_INTEGER) ||
      discount > original ||
      discounted < 0n
    ) {
      throw new RangeError("Checkout display amount is outside the safe minor-unit range");
    }
    return {
      ...item,
      lineSubtotal: Number(discounted),
    };
  });
  let priceDisplay = buildCheckoutTaxPriceDisplay({
    displayBasis: policy.taxDisplayCart,
    priceBasis,
    items,
    shippingAmount: input.shippingAmount,
    ...(input.fees ? { fees: input.fees } : null),
    taxAmount: input.total,
    ...(input.breakdown ? { breakdown: input.breakdown } : null),
  });
  const inclusiveLocationResolved =
    priceBasis !== "inclusive" || Boolean(policy.shopTaxAddress && selectedTaxDestination);
  if (!inclusiveLocationResolved) {
    priceDisplay = { ...priceDisplay, available: false };
  }

  let displayOriginalLineAmounts = Object.fromEntries(
    input.items.map((item) => {
      const amount =
        BigInt(item.unitAmount) * BigInt(item.quantity) + BigInt(item.lineAdjustment ?? 0);
      if (amount > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw new RangeError("Checkout display amount is outside the safe minor-unit range");
      }
      return [item.variantId, Number(amount)];
    }),
  );
  const originalTotal = input.items.reduce(
    (total, item) =>
      total + (BigInt(item.unitAmount) * BigInt(item.quantity) + BigInt(item.lineAdjustment ?? 0)),
    0n,
  );
  const discountTotal = input.items.reduce((total, item) => total + BigInt(item.discount), 0n);
  if (
    originalTotal > BigInt(Number.MAX_SAFE_INTEGER) ||
    discountTotal > BigInt(Number.MAX_SAFE_INTEGER)
  ) {
    throw new RangeError("Checkout display total is outside the safe minor-unit range");
  }
  let displaySubtotal = Number(originalTotal);
  let displayDiscount =
    policy.taxDisplayCart === priceBasis ? input.totalDiscount : Number(discountTotal);
  const hasBasePriceAdjustment = Boolean(
    input.breakdown?.lines.some(
      (line) => line.baseTaxAmount !== undefined && line.amount !== line.grossAmount,
    ),
  );
  if (
    priceDisplay.available &&
    input.breakdown &&
    (policy.taxDisplayCart !== priceBasis || hasBasePriceAdjustment)
  ) {
    try {
      const baseAdjustedItems = input.items.filter((item) =>
        input.breakdown?.lines.some(
          (line) => line.variantId === item.variantId && line.baseTaxAmount !== undefined,
        ),
      );
      const productIds = baseAdjustedItems.map((item) => {
        if (!item.productId?.trim()) {
          throw new Error("Inclusive checkout tax breakdown is missing its product identity");
        }
        return item.productId;
      });
      const [candidates, taxClassRegistry, productTaxProfiles] = await Promise.all([
        loadPublishedTaxRateCandidates(),
        loadTaxClassRegistry(),
        productIds.length > 0
          ? loadPublishedProductTaxProfiles(productIds)
          : Promise.resolve<ReadonlyMap<string, PublishedProductTaxProfile>>(new Map()),
      ]);
      const ratesById = new Map(candidates.map((rate) => [String(rate.id), rate]));
      const originalAmounts = new Map<string, number>();
      for (const item of input.items) {
        const line = input.breakdown.lines.find(({ variantId }) => variantId === item.variantId);
        if (!line) {
          throw new Error("Checkout tax breakdown is missing a cart line");
        }
        const originalAmount = Number(
          BigInt(item.unitAmount) * BigInt(item.quantity) + BigInt(item.lineAdjustment ?? 0),
        );
        if (line.baseTaxAmount !== undefined) {
          if (!policy.shopTaxAddress || !selectedTaxDestination) {
            throw new Error("Inclusive checkout tax breakdown is missing its trusted locations");
          }
          const productTaxProfile = item.productId
            ? productTaxProfiles.get(item.productId)
            : undefined;
          if (!productTaxProfile || line.taxClass !== productTaxProfile.taxClass) {
            throw new Error("Inclusive checkout tax breakdown does not match its product profile");
          }
          originalAmounts.set(
            item.variantId,
            displayCatalogTaxPrice({
              amount: originalAmount,
              taxStatus: productTaxProfile.taxStatus,
              taxClass: productTaxProfile.taxClass,
              priceBasis,
              displayBasis: policy.taxDisplayCart,
              baseDestination: policy.shopTaxAddress,
              destination: selectedTaxDestination,
              rates: candidates,
              publishedTaxClasses: taxClassRegistry.active,
              removedTaxClasses: taxClassRegistry.removed,
            }),
          );
          continue;
        }
        const rates = line.taxes.map(({ rateId }) => {
          const rate = ratesById.get(String(rateId));
          if (!rate) {
            throw new Error("Checkout tax display rate is no longer published");
          }
          return { rateBps: rate.rateBps, compound: rate.compound ?? false };
        });
        const original = calculateLineTax({
          priceAmount: originalAmount,
          rates,
          priceBasis,
        });
        originalAmounts.set(
          item.variantId,
          policy.taxDisplayCart === "inclusive" ? original.grossAmount : original.netAmount,
        );
      }

      const displayedDiscounts = input.items.map((item) => {
        const original = originalAmounts.get(item.variantId);
        const discounted = priceDisplay.lineAmounts.get(item.variantId);
        if (original === undefined || discounted === undefined || discounted > original) {
          throw new Error("Checkout display discount does not reconcile");
        }
        return original - discounted;
      });
      displayOriginalLineAmounts = Object.fromEntries(originalAmounts);
      displaySubtotal = [...originalAmounts.values()].reduce((total, amount) => total + amount, 0);
      const displayedLineDiscount = displayedDiscounts.reduce((total, amount) => total + amount, 0);
      const enteredLineDiscount = input.items.reduce((total, item) => total + item.discount, 0);
      if (input.totalDiscount < enteredLineDiscount) {
        throw new Error("Checkout discount total does not reconcile");
      }
      if (policy.taxDisplayCart === priceBasis && !hasBasePriceAdjustment) {
        displayDiscount = input.totalDiscount;
      } else if (input.totalDiscount === enteredLineDiscount) {
        displayDiscount = displayedLineDiscount;
      } else {
        throw new Error("Discounted shipping cannot be converted to the configured display basis");
      }
      if (!Number.isSafeInteger(displaySubtotal) || !Number.isSafeInteger(displayDiscount)) {
        throw new RangeError("Checkout display totals exceed the safe minor-unit range");
      }
    } catch {
      priceDisplay = { ...priceDisplay, available: false };
    }
  }

  return {
    // WooCommerce applies the configured dynamic suffix to product prices.
    priceDisplaySuffix: hasDynamicPriceDisplaySuffix(policy.priceDisplaySuffix)
      ? ""
      : policy.priceDisplaySuffix,
    taxTotalDisplay: policy.taxTotalDisplay,
    taxDisplayCart: policy.taxDisplayCart,
    taxPriceBasis: priceBasis,
    taxDisplayUnavailable: !priceDisplay.available,
    taxDisplayMessage: priceDisplay.available
      ? ""
      : priceBasis === "inclusive" && !inclusiveLocationResolved
        ? "Inclusive prices need a configured shop tax address and resolved checkout tax location."
        : "The configured tax price display is unavailable for this checkout. Payment is paused until the host supplies a matching tax breakdown.",
    displayLineAmounts: Object.fromEntries(priceDisplay.lineAmounts),
    displayOriginalLineAmounts,
    displaySubtotal,
    displayDiscount,
    displayShippingAmount: priceDisplay.shippingAmount,
    displayFeeAmounts: Object.fromEntries(priceDisplay.feeAmounts),
    taxDisplayLines: buildCheckoutTaxDisplayLines({
      total: input.total,
      display: policy.taxTotalDisplay,
      ...(input.breakdown ? { breakdown: input.breakdown } : null),
      ...(input.fees ? { fees: input.fees } : null),
      names,
    }),
  };
}
