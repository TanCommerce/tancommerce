import type { CheckoutAdjustmentItem, StripeCheckoutOptions } from "./types.ts";

type AdjustmentResolver = NonNullable<StripeCheckoutOptions["resolveAdjustments"]>;
type Input = Parameters<AdjustmentResolver>[0];
type PackageContext = Pick<Input, "checkoutDestination" | "currency" | "request">;

export type ShippingPackage = {
  id: string;
  variantIds: ReadonlyArray<string>;
  carrier?: "chowdeck-relay" | "fez-delivery";
  quote: (
    items: ReadonlyArray<Readonly<CheckoutAdjustmentItem>>,
    context: PackageContext,
  ) => Promise<{ amount: number; currency: string; revision: string } | null>;
};

export type ShippingService = {
  /** ID of a saved host-resolved shipping method in the applicable CMS zone. */
  methodId: string;
  packages: (input: Input) => ReadonlyArray<ShippingPackage>;
};

async function quoteService(service: ShippingService, input: Input) {
  const shippable = new Map(
    input.items.filter((item) => item.requiresShipping).map((item) => [item.variantId, item]),
  );
  const packages = service.packages(input);
  if (shippable.size === 0 || packages.length === 0 || packages.length > 20) {
    return null;
  }
  const assigned = new Set<string>();
  const packageIds = new Set<string>();
  const shipments = [];
  for (const parcel of packages) {
    if (
      !/^[a-zA-Z0-9_-]{1,100}$/.test(parcel.id) ||
      packageIds.has(parcel.id) ||
      parcel.variantIds.length === 0
    ) {
      return null;
    }
    packageIds.add(parcel.id);
    const items = [];
    for (const variantId of parcel.variantIds) {
      const item = shippable.get(variantId);
      if (!item || assigned.has(variantId)) {
        return null;
      }
      assigned.add(variantId);
      items.push(item);
    }
    shipments.push({ parcel, items });
  }
  if (assigned.size !== shippable.size) {
    return null;
  }

  const quotes = await Promise.all(
    shipments.map(async ({ parcel, items }) => {
      const result = await parcel.quote(items, {
        checkoutDestination: input.checkoutDestination,
        currency: input.currency,
        request: input.request,
      });
      if (
        !result ||
        result.currency !== input.currency ||
        !Number.isSafeInteger(result.amount) ||
        result.amount < 0 ||
        !result.revision
      ) {
        return null;
      }
      return [parcel.id, parcel.variantIds, result, parcel.carrier ?? null] as const;
    }),
  );
  let amount = 0;
  for (const quote of quotes) {
    if (!quote) {
      return null;
    }
    amount += quote[2].amount;
  }
  if (!Number.isSafeInteger(amount)) {
    return null;
  }
  const data = new TextEncoder().encode(JSON.stringify(quotes));
  const digest = await crypto.subtle.digest("SHA-256", data);
  const revision = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  return {
    methodId: service.methodId,
    amount,
    revision,
    packages: quotes.flatMap((quote) =>
      quote
        ? [{ id: quote[0], amount: quote[2].amount, ...(quote[3] ? { carrier: quote[3] } : null) }]
        : [],
    ),
  };
}

/** Compose complete package offers with host-owned tax and discount calculation. */
export function createShippingCheckoutResolver(options: {
  services: ReadonlyArray<ShippingService>;
  price: (
    input: Input,
    shipping?: Readonly<{ methodId: string; amount: number }>,
  ) => ReturnType<AdjustmentResolver>;
}): AdjustmentResolver {
  const serviceIds = new Set(options.services.map(({ methodId }) => methodId));
  if (serviceIds.size !== options.services.length || serviceIds.has("")) {
    throw new Error("Shipping services must have distinct configured method IDs.");
  }
  return async (input) => {
    const applicable = options.services.filter(({ methodId }) =>
      input.availableHostShippingMethodIds?.includes(methodId),
    );
    const offers = input.checkoutDestination
      ? (
          await Promise.all(
            applicable.map((service) => quoteService(service, input).catch(() => null)),
          )
        ).filter((offer) => offer !== null)
      : [];
    const selected = offers.find(({ methodId }) => methodId === input.shippingMethodId);
    if (input.shippingMethodId && serviceIds.has(input.shippingMethodId) && !selected) {
      return null;
    }
    const pricing = await options.price(input, selected);
    if (!pricing) {
      return null;
    }
    return { ...pricing, shippingOffers: offers };
  };
}

export type ShippingPackageRule = {
  claims: (line: Readonly<CheckoutAdjustmentItem>) => boolean;
  createPackage: (variantIds: ReadonlyArray<string>) => ShippingPackage;
};

/** Assign physical lines to the first claiming provider, with a final merchant package. */
export function planShippingPackages(
  items: Input["items"],
  rules: ReadonlyArray<ShippingPackageRule>,
  merchant?: ShippingPackageRule["createPackage"],
): Array<ShippingPackage> {
  const claimed = rules.map(() => [] as Array<string>);
  const remaining: Array<string> = [];
  for (const item of items) {
    if (item.requiresShipping) {
      const index = rules.findIndex((rule) => rule.claims(item));
      (claimed[index] ?? remaining).push(item.variantId);
    }
  }
  if (remaining.length > 0 && !merchant) {
    return [];
  }
  const packages = rules.flatMap((rule, index) =>
    claimed[index].length ? [rule.createPackage(claimed[index])] : [],
  );
  if (merchant && remaining.length > 0) {
    packages.push(merchant(remaining));
  }
  return packages;
}
