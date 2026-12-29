import { bundleCartLine } from "../bundle-storefront.ts";
import { productAddOnSelectionLines } from "../product-add-ons.ts";
import { readSavedShippingAddresses } from "../saved-shipping-addresses.server.ts";
import { savedAddressLabel } from "../saved-shipping-addresses.ts";
import type { SavedShippingAddresses } from "../saved-shipping-addresses.ts";
import { CartReminderConsent } from "../cart-reminder-consent.tsx";
import { checkoutPaymentSelection } from "../checkout-payment-selection.ts";
import { createCheckoutUpdateLock } from "../checkout-update-lock.ts";
import { StoreShell } from "../store-shell.tsx";
import { Card, CardContent } from "../components/ui/card.tsx";
import { Button } from "../components/ui/button.tsx";
import "./storefront.css";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { createServerFn, useServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { useRef, useState } from "react";
import type { FormEvent } from "react";
import { PresentedMoney } from "../currency-presentation.tsx";
import { z } from "zod";
import {
  checkoutCommand,
  CheckoutRequestError,
  privateHeaders,
  readCheckoutBookmark,
  saveCheckoutBookmark,
} from "../checkout-client.ts";
import {
  abandonedCartOptions,
  cmsCheckoutRequest,
  setCheckoutBillingDestination,
  setCheckoutDestination,
  setCheckoutShippingMethod,
} from "../checkout-host.ts";
import { loadOrderQuantityGuidance, loadQuantityGuidance } from "../quantity-guidance.server.ts";
import { orderQuantityGuidanceLines, quantityGuidanceLines } from "../quantity-guidance.ts";
import { CartAction } from "./cart-actions.tsx";
import { ProductImage } from "../product-image.tsx";
import { SalePrice } from "../sale-price.tsx";
import { CheckoutFeeRows, CheckoutTaxRows } from "../tax-display.tsx";
import { navigateTo } from "../storefront-navigation.ts";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "../components/ui/field.tsx";
import { Input } from "../components/ui/input.tsx";
import type { CompatibleCatalogApi } from "../catalog-api.ts";
import { LinkedProducts, selectCrossSells } from "../linked-products.tsx";

const amount = z.int().nonnegative();

async function checkoutCrossSells(api: CompatibleCatalogApi, cartIds: Array<string>) {
  const lookup = api.readCatalogProductLinks;
  if (!lookup) {
    return [];
  }
  const recommendations = new Array<{ id: string; title: string }>();
  for (const id of cartIds) {
    const links = await lookup(id).catch(() => null);
    recommendations.push(...(links?.crossSells ?? []));
    const selected = selectCrossSells(cartIds, recommendations);
    if (selected.length >= 4) {
      return selected.slice(0, 4);
    }
  }
  return selectCrossSells(cartIds, recommendations).slice(0, 4);
}
const taxRateAmount = z.object({
  rateId: z.union([z.string(), z.number()]),
  amount,
});
const checkoutFee = z.object({
  id: z.string(),
  name: z.string(),
  amount,
  taxable: z.boolean(),
  taxClass: z.string().nullable(),
  taxes: z.array(taxRateAmount),
  taxAmount: amount,
  grossAmount: amount,
});
const taxBreakdownForDisplay = z.object({
  priceBasis: z.enum(["exclusive", "inclusive"]).optional(),
  lines: z.array(
    z.object({
      variantId: z.string(),
      taxClass: z.string().optional(),
      baseTaxAmount: amount.optional(),
      amount,
      netAmount: amount,
      grossAmount: amount,
      taxAmount: amount,
      taxes: z.array(taxRateAmount),
    }),
  ),
  shipping: z.object({
    amount,
    netAmount: amount,
    grossAmount: amount,
    taxAmount: amount,
    taxes: z.array(taxRateAmount),
  }),
  taxAmount: amount,
});
const checkoutDestination = z
  .strictObject({
    country: z
      .string()
      .trim()
      .regex(/^[a-zA-Z]{2}$/),
    region: z.string().trim().max(128).optional(),
    postcode: z.string().trim().max(32).optional(),
    city: z.string().trim().max(128).optional(),
  })
  .transform(({ country, region, postcode, city }) => ({
    country: country.toUpperCase(),
    ...(region ? { region } : null),
    ...(postcode ? { postcode } : null),
    ...(city ? { city } : null),
  }));
const pickupDetails = z.object({
  location: z.string().optional(),
  instructions: z.string().optional(),
  hours: z.string().optional(),
});
const quote = z.object({
  version: z.string(),
  currency: z.string(),
  subtotal: amount,
  payableAmount: amount,
  shippingRequired: z.boolean(),
  acceptsShippingStreet: z.literal(true).optional(),
  shippingMethodRequired: z.boolean().optional(),
  shippingMethods: z
    .array(
      z.object({
        id: z.string(),
        name: z.string(),
        amount,
        currency: z.string(),
        pickup: pickupDetails.optional(),
      }),
    )
    .optional(),
  unsupportedShippingMethodCount: amount.optional(),
  items: z.array(
    z.object({
      variantId: z.string(),
      productId: z.string().optional(),
      attributeTermIds: z.array(z.string()).optional(),
      quantity: amount,
      unitAmount: amount,
      lineAdjustment: z.int().safe().optional(),
      configuration: z.record(z.string(), z.json()).optional(),
      lineSubtotal: amount,
      backorderNotice: z.literal(true).optional(),
    }),
  ),
  adjustments: z.object({
    shipping: amount,
    discount: amount,
    tax: amount,
    fees: z.array(checkoutFee).optional(),
    taxBreakdown: taxBreakdownForDisplay.optional(),
    shippingMethodId: z.string().optional(),
    shippingPackages: z.array(z.object({ id: z.string(), amount })).optional(),
  }),
  coupon: z
    .object({
      code: z.string(),
      discountType: z.enum(["percent", "fixed_product", "fixed_cart"]),
      discount: amount,
      lineDiscounts: z.array(z.object({ variantId: z.string(), amount })),
      ruleRevision: amount,
      freeShipping: z.boolean(),
    })
    .optional(),
  coupons: z
    .array(
      z.object({
        code: z.string(),
        discountType: z.enum(["percent", "fixed_product", "fixed_cart"]),
        discount: amount,
        lineDiscounts: z.array(z.object({ variantId: z.string(), amount })),
        ruleRevision: amount,
        freeShipping: z.boolean(),
      }),
    )
    .optional(),
  priceChanges: z.array(
    z.object({
      variantId: z.string(),
      previous: z.object({ unitAmount: amount, currency: z.string() }),
      current: z.object({ unitAmount: amount, currency: z.string() }),
    }),
  ),
});
const availableShippingMethod = z.object({
  id: z.string(),
  name: z.string(),
  amount,
  currency: z.string(),
  pickup: pickupDetails.optional(),
});
const listDeliveryAreas = createServerFn({ method: "GET" })
  .validator(checkoutDestination)
  .handler(async ({ data }) => {
    const { loadDeliveryAreas } = await import("../checkout-delivery-areas.server.ts");
    return loadDeliveryAreas(data);
  });

const saveCheckoutDestination = createServerFn({ method: "POST" })
  .validator(z.strictObject({ destination: checkoutDestination.nullable() }))
  .handler(async ({ data }) => {
    const response = await setCheckoutDestination(getRequest(), data.destination);
    const body: unknown = await response.json();
    if (!response.ok) {
      const message = z.object({ error: z.object({ message: z.string() }) }).safeParse(body).data
        ?.error.message;
      throw new Error(message ?? "The checkout destination could not be updated.");
    }
    if (!z.object({ result: z.unknown() }).safeParse(body).success) {
      throw new Error("The checkout destination could not be confirmed.");
    }
    return { updated: true };
  });
const saveCheckoutBillingDestination = createServerFn({ method: "POST" })
  .validator(z.strictObject({ destination: checkoutDestination.nullable() }))
  .handler(async ({ data }) => {
    const response = await setCheckoutBillingDestination(getRequest(), data.destination);
    const body: unknown = await response.json();
    if (!response.ok) {
      const message = z.object({ error: z.object({ message: z.string() }) }).safeParse(body).data
        ?.error.message;
      throw new Error(message ?? "The billing location could not be updated.");
    }
    if (!z.object({ result: z.unknown() }).safeParse(body).success) {
      throw new Error("The billing location could not be confirmed.");
    }
    return { updated: true };
  });
const saveCheckoutShippingMethod = createServerFn({ method: "POST" })
  .validator(z.strictObject({ shippingMethodId: z.string().trim().min(1).max(200).nullable() }))
  .handler(async ({ data }) => {
    const response = await setCheckoutShippingMethod(getRequest(), data.shippingMethodId);
    const body: unknown = await response.json();
    if (!response.ok) {
      const message = z.object({ error: z.object({ message: z.string() }) }).safeParse(body).data
        ?.error.message;
      throw new Error(message ?? "The shipping method could not be updated.");
    }
    if (!z.object({ result: z.unknown() }).safeParse(body).success) {
      throw new Error("The shipping method could not be confirmed.");
    }
    return { updated: true };
  });
const availableProvider = z.object({
  id: z.string(),
  label: z.string(),
  currency: z.string(),
  style: z.string(),
  paymentMethods: z.array(z.string()),
  features: z.array(z.string()),
  marketplace: z.object({ timing: z.string(), feeBearer: z.string() }).nullable(),
});
const availableOfflinePayment = z.object({
  method: z.enum(["bank_transfer", "cheque", "cod"]),
  title: z.string(),
  description: z.string(),
});
type CheckoutPaymentChoice =
  | { id: string; kind: "provider"; label: string; providerId: string }
  | { id: "stripe-default"; kind: "stripe"; label: string }
  | {
      id: string;
      kind: "offline";
      label: string;
      description: string;
      method: z.infer<typeof availableOfflinePayment>["method"];
    };
async function startOfflinePayment(
  checkoutId: string,
  method: z.infer<typeof availableOfflinePayment>["method"],
) {
  const created = await checkoutCommand(
    "tancommerceCreateOfflineOrder",
    { checkoutId, method },
    z.object({ orderId: z.string(), method: z.string() }),
  );
  navigateTo("/checkout/result?checkoutId=" + encodeURIComponent(created.orderId));
}
const checkoutCartSchema = z.object({
  result: z.object({
    currency: z.string().nullable(),
    items: z.array(z.object({ productId: z.string(), variantId: z.string() })),
  }),
});

async function readCheckoutCart(request: Request) {
  const response = await cmsCheckoutRequest(request, "tancommerceGetCart", {});
  return response.ok ? checkoutCartSchema.safeParse(await response.json()).data?.result : undefined;
}

async function checkoutCatalogProducts(
  api: CompatibleCatalogApi,
  request: Request,
  cart?: z.infer<typeof checkoutCartSchema>["result"],
) {
  if (!api.readCatalogProduct) {
    return api.readCatalog();
  }
  const { storefrontBundlesEnabled } = await import("../bundle-storefront.server.ts");
  const lookup = (id: string) =>
    api.readCatalogProduct!(id, { includeBundles: storefrontBundlesEnabled() });
  const items = (cart ?? (await readCheckoutCart(request)))?.items ?? [];
  const ids = [...new Set(items.map(({ productId }) => productId))];
  const products = [];
  for (let offset = 0; offset < ids.length; offset += 32) {
    const rows = await Promise.all(ids.slice(offset, offset + 32).map((id) => lookup(id)));
    products.push(...rows.filter((product) => product !== null));
  }
  return products;
}

function availableCartCurrencies(
  items: ReadonlyArray<{ variantId: string }>,
  variants: ReadonlyMap<
    string,
    {
      price: { currency: string };
      additionalCurrencyPrices?: ReadonlyArray<{ currency: string }>;
    }
  >,
  currentCurrency: string | null,
) {
  const supportedCurrencies = items.map(({ variantId }) => {
    const variant = variants.get(variantId);
    return new Set(
      variant
        ? [
            variant.price.currency,
            ...(variant.additionalCurrencyPrices ?? []).map(({ currency }) => currency),
          ]
        : [],
    );
  });
  return [...(supportedCurrencies[0] ?? [])]
    .filter(
      (currency) =>
        currency !== currentCurrency && supportedCurrencies.every((set) => set.has(currency)),
    )
    .sort();
}

const load = createServerFn({ method: "GET" }).handler(async () => {
  const response = await cmsCheckoutRequest(getRequest(), "tancommerceGetCheckoutQuote", {});
  const body: unknown = await response.json();
  const error = z
    .object({
      error: z.object({ details: z.object({ reason: z.string() }).optional() }),
    })
    .safeParse(body).data?.error;
  if (error?.details?.reason === "ACCOUNT_REQUIRED") {
    return { accountRequired: true as const };
  }
  if (error?.details?.reason === "CART_CURRENCY_PRICE_UNAVAILABLE") {
    const request = getRequest();
    const cart = await readCheckoutCart(request);
    const api: CompatibleCatalogApi = await import("tancommerce/catalog");
    const products = cart ? await checkoutCatalogProducts(api, request, cart) : [];
    const variants = new Map(
      products.flatMap(({ variants }) => variants.map((variant) => [variant.id, variant] as const)),
    );
    return {
      currencyUnavailable: true as const,
      currencyChoices: availableCartCurrencies(cart?.items ?? [], variants, cart?.currency ?? null),
    };
  }
  const sellingCountryRequired =
    error?.details?.reason === "SELLING_COUNTRY_REQUIRED" ||
    error?.details?.reason === "SELLING_COUNTRY_UNAVAILABLE";
  if (error?.details?.reason === "TAX_BILLING_DESTINATION_REQUIRED" || sellingCountryRequired) {
    const billingDestinationInputEnabled =
      sellingCountryRequired ||
      process.env.TANCOMMERCE_CHECKOUT_BILLING_DESTINATION_INPUT === "true";
    const checkoutDestinationInputEnabled =
      process.env.TANCOMMERCE_CHECKOUT_DESTINATION_INPUT === "true";
    let savedDestination: z.infer<typeof checkoutDestination> | undefined;
    let savedBillingDestination: z.infer<typeof checkoutDestination> | undefined;
    if (billingDestinationInputEnabled || checkoutDestinationInputEnabled) {
      const cartResponse = await cmsCheckoutRequest(getRequest(), "tancommerceGetCart", {});
      if (cartResponse.ok) {
        const cartBody: unknown = await cartResponse.json();
        const savedCart = z
          .object({
            result: z.object({
              billingDestination: checkoutDestination.optional(),
              checkoutDestination: checkoutDestination.optional(),
            }),
          })
          .safeParse(cartBody).data?.result;
        savedBillingDestination = savedCart?.billingDestination;
        savedDestination = savedCart?.checkoutDestination;
      }
    }
    return {
      billingDestinationRequired: true as const,
      ...(sellingCountryRequired ? { sellingCountryRequired: true as const } : null),
      billingDestinationInputEnabled,
      checkoutDestinationInputEnabled,
      savedShippingBook: checkoutDestinationInputEnabled
        ? await readSavedShippingAddresses(getRequest())
        : null,
      ...(savedDestination ? { checkoutDestination: savedDestination } : null),
      ...(savedBillingDestination ? { billingDestination: savedBillingDestination } : null),
    };
  }
  if (error?.details?.reason === "COUPON_UNAVAILABLE") {
    return { couponUnavailable: true as const };
  }
  if (
    error?.details?.reason === "SHIPPING_METHOD_UNAVAILABLE" ||
    error?.details?.reason === "SHIPPING_METHOD_RATE_UNSUPPORTED"
  ) {
    const cartResponse = await cmsCheckoutRequest(getRequest(), "tancommerceGetCart", {});
    if (cartResponse.ok) {
      const cartBody: unknown = await cartResponse.json();
      const savedMethodId = z
        .object({ result: z.object({ shippingMethodId: z.string().optional() }) })
        .safeParse(cartBody).data?.result.shippingMethodId;
      if (savedMethodId) {
        return { shippingMethodUnavailable: true as const };
      }
    }
    return null;
  }
  const result = z.object({ result: quote }).safeParse(body).data?.result;
  if (!result) {
    return null;
  }
  const { loadCheckoutTaxPresentation } = await import("../checkout-tax-display.server.ts");
  const discountByVariant = new Map<string, bigint>();
  for (const coupon of result.coupons ?? (result.coupon ? [result.coupon] : [])) {
    for (const line of coupon.lineDiscounts) {
      discountByVariant.set(
        line.variantId,
        (discountByVariant.get(line.variantId) ?? 0n) + BigInt(line.amount),
      );
    }
  }
  for (const discount of discountByVariant.values()) {
    if (discount > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new RangeError("Checkout discount is outside the safe minor-unit range");
    }
  }
  const checkoutDestinationInputEnabled =
    process.env.TANCOMMERCE_CHECKOUT_DESTINATION_INPUT === "true";
  const billingDestinationInputEnabled =
    process.env.TANCOMMERCE_CHECKOUT_BILLING_DESTINATION_INPUT === "true";
  let savedDestination: z.infer<typeof checkoutDestination> | undefined;
  let savedBillingDestination: z.infer<typeof checkoutDestination> | undefined;
  let selectedShippingMethodId: string | undefined;
  let shippingMethods: Array<z.infer<typeof availableShippingMethod>> = [];
  let unsupportedShippingMethodCount = 0;
  const cartResponse = await cmsCheckoutRequest(getRequest(), "tancommerceGetCart", {});
  if (cartResponse.ok) {
    const cartBody: unknown = await cartResponse.json();
    const savedCart = z
      .object({
        result: z.object({
          checkoutDestination: checkoutDestination.optional(),
          billingDestination: checkoutDestination.optional(),
          shippingMethodId: z.string().optional(),
        }),
      })
      .safeParse(cartBody).data?.result;
    savedDestination = savedCart?.checkoutDestination;
    savedBillingDestination = savedCart?.billingDestination;
    selectedShippingMethodId = result.shippingRequired ? savedCart?.shippingMethodId : undefined;
  }
  if (checkoutDestinationInputEnabled && savedDestination) {
    shippingMethods = result.shippingMethods ?? [];
    unsupportedShippingMethodCount = result.unsupportedShippingMethodCount ?? 0;
  }
  const taxPresentation = await loadCheckoutTaxPresentation({
    total: result.adjustments.tax,
    totalDiscount: result.adjustments.discount,
    items: result.items.map((item) => ({
      variantId: item.variantId,
      productId: item.productId,
      unitAmount: item.unitAmount,
      lineAdjustment: item.lineAdjustment,
      quantity: item.quantity,
      discount: Number(discountByVariant.get(item.variantId) ?? 0n),
    })),
    shippingAmount: result.adjustments.shipping,
    ...(result.adjustments.fees ? { fees: result.adjustments.fees } : null),
    ...(savedDestination ? { shippingDestination: savedDestination } : null),
    ...(savedBillingDestination ? { billingDestination: savedBillingDestination } : null),
    ...(result.adjustments.taxBreakdown ? { breakdown: result.adjustments.taxBreakdown } : null),
  });
  const api: CompatibleCatalogApi = await import("tancommerce/catalog");
  const attributes = result.items.some((item) => item.attributeTermIds?.length)
    ? ((await api.readCatalogAttributes?.().catch(() => [])) ?? [])
    : [];
  const attributeLabels = new Map(
    attributes.flatMap((attribute) =>
      attribute.terms.map((term) => [term.id, `${attribute.name}: ${term.name}`]),
    ),
  );
  const products = await checkoutCatalogProducts(api, getRequest());
  const productDetails = new Map(
    products.flatMap((product) =>
      product.variants.map(
        (variant) =>
          [
            variant.id,
            {
              title: product.title,
              image: product.image,
              price: variant.price,
              regularPrice: variant.regularPrice,
              additionalCurrencyPrices: variant.additionalCurrencyPrices,
            },
          ] as const,
      ),
    ),
  );
  const currencyChoices = availableCartCurrencies(result.items, productDetails, result.currency);
  const privacyResponse = await cmsCheckoutRequest(
    getRequest(),
    "tancommerceGetCheckoutPrivacyNotice",
    {},
  );
  if (!privacyResponse.ok) {
    throw new Error("The checkout privacy notice could not be loaded.");
  }
  const privacyBody: unknown = await privacyResponse.json();
  const { notice: privacyNotice } = z
    .object({
      result: z.object({ notice: z.string().max(2000) }),
    })
    .parse(privacyBody).result;
  const selectionResponse = await cmsCheckoutRequest(
    getRequest(),
    "tancommerceGetCheckoutPaymentSelection",
    {},
  );
  const selectionBody: unknown = selectionResponse.ok ? await selectionResponse.json() : null;
  const requirePaymentSelection =
    z.object({ result: z.object({ requireSelection: z.boolean() }) }).safeParse(selectionBody).data
      ?.result.requireSelection ?? true;
  const [quantityGuidance, orderQuantityGuidance] = await Promise.all([
    loadQuantityGuidance(
      getRequest(),
      result.items.map((item) => item.variantId),
    ),
    loadOrderQuantityGuidance(getRequest()),
  ]);
  return {
    ...result,
    quantityGuidance,
    orderQuantityGuidance,
    requirePaymentSelection,
    currencyChoices,
    privacyNotice,
    crossSells: await checkoutCrossSells(api, [
      ...new Set(result.items.flatMap((item) => (item.productId ? [item.productId] : []))),
    ]),
    ...taxPresentation,
    savedShippingBook:
      checkoutDestinationInputEnabled && result.shippingRequired
        ? await readSavedShippingAddresses(getRequest())
        : null,
    abandonedCartEnabled: Boolean(abandonedCartOptions()),
    checkoutDestinationInputEnabled,
    billingDestinationInputEnabled,
    ...(savedDestination ? { checkoutDestination: savedDestination } : null),
    ...(savedBillingDestination ? { billingDestination: savedBillingDestination } : null),
    ...(selectedShippingMethodId ? { selectedShippingMethodId } : null),
    shippingMethodSelectionEnabled: Boolean(
      savedDestination && shippingMethods.length + unsupportedShippingMethodCount > 0,
    ),
    shippingMethods,
    unsupportedShippingMethodCount,
    items: result.items.map((item) => ({
      ...item,
      attributeLabels: item.attributeTermIds?.map((id) => attributeLabels.get(id) ?? id) ?? [],
      displayAmount: taxPresentation.taxDisplayUnavailable
        ? null
        : (taxPresentation.displayOriginalLineAmounts[item.variantId] ?? null),
      afterCouponDisplayAmount: taxPresentation.taxDisplayUnavailable
        ? null
        : (taxPresentation.displayLineAmounts[item.variantId] ?? null),
      title: productDetails.get(item.variantId)?.title ?? item.variantId,
      image: productDetails.get(item.variantId)?.image ?? null,
      ...(taxPresentation.taxPriceBasis === taxPresentation.taxDisplayCart &&
      productDetails.get(item.variantId)?.price.currency === result.currency &&
      productDetails.get(item.variantId)?.price.amount === item.unitAmount &&
      productDetails.get(item.variantId)?.regularPrice
        ? {
            regularUnitAmount: productDetails.get(item.variantId)?.regularPrice?.amount,
          }
        : null),
    })),
  };
});

function BillingLocationForm({
  initialDestination,
  required = false,
  onStart,
  onFinish,
  disabled = false,
}: {
  initialDestination?: z.infer<typeof checkoutDestination>;
  required?: boolean;
  onStart?: () => boolean;
  onFinish?: () => void;
  disabled?: boolean;
}) {
  const router = useRouter();
  const saveBillingDestination = useServerFn(saveCheckoutBillingDestination);
  const [country, setCountry] = useState(initialDestination?.country ?? "");
  const [region, setRegion] = useState(initialDestination?.region ?? "");
  const [postcode, setPostcode] = useState(initialDestination?.postcode ?? "");
  const [city, setCity] = useState(initialDestination?.city ?? "");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");

  async function update(destination: z.infer<typeof checkoutDestination> | null) {
    if (onStart?.() === false) {
      return;
    }
    setBusy(true);
    setNotice("");
    try {
      await saveBillingDestination({ data: { destination } });
      setNotice(
        destination
          ? "Billing location saved. Your tax and totals have been refreshed."
          : "Billing location cleared. Your tax and totals have been refreshed.",
      );
      await router.invalidate();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Billing location could not be saved.");
    } finally {
      setBusy(false);
      onFinish?.();
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsed = checkoutDestination.safeParse({ country, region, postcode, city });
    if (!parsed.success) {
      setNotice("Enter a two-letter country code to update the billing location.");
      return;
    }
    void update(parsed.data);
  }

  return (
    <section
      aria-labelledby="checkout-billing-location-heading"
      className="flex flex-col gap-3 border-t border-border pt-4"
    >
      <h2 id="checkout-billing-location-heading" className="m-0 text-lg font-semibold">
        Billing location{required ? " required for checkout" : ""}
      </h2>
      <p className="m-0 text-sm text-muted-foreground">
        Enter a country and optional region, postal code, and city. The store uses this location for
        selling restrictions and applicable tax settings. It is not a full billing address.
      </p>
      <form className="flex flex-col gap-3" onSubmit={submit}>
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="checkout-billing-country">Billing country code</FieldLabel>
            <Input
              id="checkout-billing-country"
              name="billingCountry"
              autoComplete="section-billing country"
              maxLength={2}
              required
              value={country}
              onChange={(event) => setCountry(event.currentTarget.value)}
              aria-describedby="checkout-billing-country-help"
            />
            <FieldDescription id="checkout-billing-country-help">
              Use a two-letter country code, such as US or GB.
            </FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor="checkout-billing-region">Billing region or state</FieldLabel>
            <Input
              id="checkout-billing-region"
              name="billingRegion"
              autoComplete="section-billing address-level1"
              maxLength={128}
              value={region}
              onChange={(event) => setRegion(event.currentTarget.value)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="checkout-billing-postcode">Billing postal code</FieldLabel>
            <Input
              id="checkout-billing-postcode"
              name="billingPostcode"
              autoComplete="section-billing postal-code"
              maxLength={32}
              value={postcode}
              onChange={(event) => setPostcode(event.currentTarget.value)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="checkout-billing-city">Billing city or town</FieldLabel>
            <Input
              id="checkout-billing-city"
              name="billingCity"
              autoComplete="section-billing address-level2"
              maxLength={128}
              value={city}
              onChange={(event) => setCity(event.currentTarget.value)}
            />
          </Field>
        </FieldGroup>
        <div className="flex flex-wrap gap-3">
          <Button type="submit" variant="outline" disabled={busy || disabled}>
            {busy ? "Updating…" : "Save billing location"}
          </Button>
          {initialDestination && (
            <Button
              type="button"
              variant="ghost"
              disabled={busy || disabled}
              onClick={() => {
                setCountry("");
                setRegion("");
                setPostcode("");
                setCity("");
                void update(null);
              }}
            >
              Clear billing location
            </Button>
          )}
        </div>
      </form>
      <p role="status" aria-live="polite">
        {notice}
      </p>
    </section>
  );
}

function SavedShippingAddressPicker({
  book,
  disabled,
  onApply,
}: {
  book: SavedShippingAddresses;
  disabled: boolean;
  onApply: (id: string) => Promise<void>;
}) {
  const [selected, setSelected] = useState(book.defaultId ?? "");
  const valid = book.addresses.some(({ id }) => id === selected);
  return (
    <div className="flex flex-wrap items-end gap-3">
      <Field className="flex-1">
        <FieldLabel htmlFor="checkout-saved-shipping-address">Saved shipping address</FieldLabel>
        <select
          id="checkout-saved-shipping-address"
          className="rounded-md border bg-background px-3 py-2"
          disabled={disabled}
          value={valid ? selected : ""}
          onChange={(event) => setSelected(event.currentTarget.value)}
        >
          <option value="">Choose an address</option>
          {book.addresses.map(({ id, address }) => (
            <option key={id} value={id}>
              {savedAddressLabel(address)}
            </option>
          ))}
        </select>
      </Field>
      <Button
        type="button"
        variant="outline"
        disabled={disabled || !valid}
        onClick={() => void onApply(selected)}
      >
        Use saved address
      </Button>
    </div>
  );
}

function CheckoutDestinationForm({
  initialDestination,
  onStart,
  onFinish,
  disabled = false,
}: {
  initialDestination?: z.infer<typeof checkoutDestination>;
  onStart?: () => boolean;
  onFinish?: () => void;
  disabled?: boolean;
}) {
  const router = useRouter();
  const saveDestination = useServerFn(saveCheckoutDestination);
  const listAreas = useServerFn(listDeliveryAreas);
  const [country, setCountry] = useState(initialDestination?.country ?? "");
  const [region, setRegion] = useState(initialDestination?.region ?? "");
  const [postcode, setPostcode] = useState(initialDestination?.postcode ?? "");
  const [city, setCity] = useState(initialDestination?.city ?? "");
  const [areaOptions, setAreaOptions] = useState<{ key: string; cities: Array<string> }>();
  const areaKey = JSON.stringify([country, region, postcode]);
  const areaRequest = useRef(0);
  const cities = areaOptions?.key === areaKey ? areaOptions.cities : [];
  async function suggestAreas() {
    const parsed = checkoutDestination.safeParse({ country, region, postcode });
    if (!parsed.success || areaOptions?.key === areaKey) {
      return;
    }
    try {
      const request = ++areaRequest.current;
      const suggestions = await listAreas({ data: parsed.data });
      if (request === areaRequest.current) {
        setAreaOptions({ key: areaKey, cities: suggestions });
      }
    } catch {
      // Manual city entry remains available if suggestions cannot be loaded.
    }
  }
  const [hasSavedDestination, setHasSavedDestination] = useState(Boolean(initialDestination));
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");

  async function update(destination: z.infer<typeof checkoutDestination> | null) {
    if (onStart?.() === false) {
      return;
    }
    setBusy(true);
    setNotice("");
    try {
      await saveDestination({ data: { destination } });
      setHasSavedDestination(Boolean(destination));
      setNotice(
        destination
          ? "Checkout destination saved. Your totals have been refreshed."
          : "Checkout destination cleared. Your totals have been refreshed.",
      );
      await router.invalidate();
    } catch (error) {
      setNotice(
        error instanceof Error ? error.message : "Checkout destination could not be saved.",
      );
    } finally {
      setBusy(false);
      onFinish?.();
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsed = checkoutDestination.safeParse({ country, region, postcode, city });
    if (!parsed.success) {
      setNotice("Enter a two-letter country code to update your checkout destination.");
      return;
    }
    void update(parsed.data);
  }

  return (
    <section
      aria-labelledby="checkout-destination-heading"
      className="flex flex-col gap-3 border-t border-border pt-4"
    >
      <h2 id="checkout-destination-heading" className="m-0 text-lg font-semibold">
        Checkout destination
      </h2>
      <p className="m-0 text-sm text-muted-foreground">
        Enter a country and optional location details. Store policy determines whether these details
        affect shipping or tax. This is not a full billing or delivery address.
      </p>
      <form className="flex flex-col gap-3" onSubmit={submit}>
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="checkout-destination-country">Country code</FieldLabel>
            <Input
              id="checkout-destination-country"
              name="country"
              autoComplete="country"
              maxLength={2}
              required
              value={country}
              onChange={(event) => setCountry(event.currentTarget.value)}
              aria-describedby="checkout-destination-country-help"
            />
            <FieldDescription id="checkout-destination-country-help">
              Use a two-letter country code, such as US or GB.
            </FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor="checkout-destination-region">Region or state</FieldLabel>
            <Input
              id="checkout-destination-region"
              name="region"
              autoComplete="address-level1"
              maxLength={128}
              value={region}
              onChange={(event) => setRegion(event.currentTarget.value)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="checkout-destination-postcode">Postal code</FieldLabel>
            <Input
              id="checkout-destination-postcode"
              name="postcode"
              autoComplete="postal-code"
              maxLength={32}
              value={postcode}
              onChange={(event) => setPostcode(event.currentTarget.value)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="checkout-destination-city">City or town</FieldLabel>
            <Input
              id="checkout-destination-city"
              name="city"
              list={cities.length ? "checkout-delivery-areas" : undefined}
              onFocus={() => void suggestAreas()}
              autoComplete="address-level2"
              maxLength={128}
              value={city}
              onChange={(event) => setCity(event.currentTarget.value)}
            />
            {cities.length > 0 && (
              <datalist id="checkout-delivery-areas">
                {cities.map((area) => (
                  <option key={area} value={area} />
                ))}
              </datalist>
            )}
          </Field>
        </FieldGroup>
        <div className="flex flex-wrap gap-3">
          <Button type="submit" variant="outline" disabled={busy || disabled}>
            {busy ? "Updating…" : "Update destination"}
          </Button>
          {hasSavedDestination && (
            <Button
              type="button"
              variant="ghost"
              disabled={busy || disabled}
              onClick={() => void update(null)}
            >
              Clear destination
            </Button>
          )}
        </div>
      </form>
      <p role="status" aria-live="polite">
        {notice}
      </p>
    </section>
  );
}

export const Route = createFileRoute("/checkout")({
  loader: () => load(),
  headers: () => ({ ...privateHeaders, "referrer-policy": "same-origin" }),
  head: () => ({ meta: [{ title: "Checkout · TanCommerce" }] }),
  component: Checkout,
});

function Checkout() {
  const review = Route.useLoaderData();
  const router = useRouter();
  const saveShippingMethod = useServerFn(saveCheckoutShippingMethod);
  const retry = useRef<ReturnType<typeof readCheckoutBookmark>>(undefined);
  const noteSubmitted = useRef(false);
  const [busy, setBusy] = useState(false);
  const [couponBusy, setCouponBusy] = useState(false);
  const [updating, setUpdating] = useState(false);
  const updateLock = useRef(createCheckoutUpdateLock());
  function beginUpdate() {
    if (!updateLock.current.tryAcquire()) {
      return false;
    }
    setUpdating(true);
    return true;
  }
  function finishUpdate() {
    updateLock.current.release();
    setUpdating(false);
  }
  const [shippingMethodBusy, setShippingMethodBusy] = useState(false);
  const [couponCode, setCouponCode] = useState("");
  const [notice, setNotice] = useState("");
  const [confirmedId, setConfirmedId] = useState<string>();
  const [email, setEmail] = useState("");
  const [customerNote, setCustomerNote] = useState("");
  const [shippingLine1, setShippingLine1] = useState("");
  const [shippingLine2, setShippingLine2] = useState("");
  const [paymentChoices, setPaymentChoices] = useState<Array<CheckoutPaymentChoice>>([]);
  const [paymentChoicesReady, setPaymentChoicesReady] = useState(false);
  const [selectedPaymentChoice, setSelectedPaymentChoice] = useState("");
  if (
    !review ||
    "accountRequired" in review ||
    "currencyUnavailable" in review ||
    "couponUnavailable" in review ||
    "shippingMethodUnavailable" in review ||
    "billingDestinationRequired" in review
  ) {
    const accountRequired = Boolean(review && "accountRequired" in review);
    const currencyUnavailable = Boolean(review && "currencyUnavailable" in review);
    const couponUnavailable = Boolean(review && "couponUnavailable" in review);
    const shippingMethodUnavailable = Boolean(review && "shippingMethodUnavailable" in review);
    const billingDestinationRequired = Boolean(review && "billingDestinationRequired" in review);
    const sellingCountryRequired = Boolean(review && "sellingCountryRequired" in review);
    const billingDestinationInputEnabled = Boolean(
      review && "billingDestinationInputEnabled" in review && review.billingDestinationInputEnabled,
    );
    const checkoutDestinationInputEnabled = Boolean(
      review &&
      "checkoutDestinationInputEnabled" in review &&
      review.checkoutDestinationInputEnabled,
    );
    const savedCheckoutDestination =
      review && "billingDestinationRequired" in review ? review.checkoutDestination : undefined;
    const savedShippingBook =
      review && "billingDestinationRequired" in review ? review.savedShippingBook : null;
    return (
      <StoreShell>
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 py-10 sm:py-16">
          <h1 className="m-0 text-3xl font-semibold tracking-tight sm:text-4xl">Checkout</h1>
          <Card>
            <CardContent className="flex flex-col gap-4">
              <h2 className="m-0 text-lg font-semibold">Order review unavailable</h2>
              <p>
                {accountRequired
                  ? "Sign in to your store account to complete checkout."
                  : currencyUnavailable
                    ? "One or more cart items are no longer priced in your selected currency."
                    : couponUnavailable
                      ? "The coupon on your cart is no longer available. Remove it to review your order."
                      : shippingMethodUnavailable
                        ? "The selected shipping method is no longer available. Clear it and choose an available method to review your order."
                        : sellingCountryRequired
                          ? "Enter a billing country supported by this store to review your order."
                          : billingDestinationRequired
                            ? "The store calculates tax from the billing location. Enter your billing location before reviewing totals."
                            : "Your cart has no available quote. Browse the catalog or try again."}
              </p>
              {review &&
                "currencyUnavailable" in review &&
                (review.currencyChoices?.length ?? 0) > 0 && (
                  <div className="flex flex-wrap gap-3">
                    {review.currencyChoices?.map((currency) => (
                      <Button
                        key={currency}
                        variant="outline"
                        disabled={updating}
                        onClick={() => void updateCurrency(currency)}
                      >
                        Switch to {currency}
                      </Button>
                    ))}
                  </div>
                )}
              {billingDestinationRequired &&
                (billingDestinationInputEnabled ? (
                  <BillingLocationForm
                    initialDestination={
                      review && "billingDestination" in review
                        ? review.billingDestination
                        : undefined
                    }
                    required
                    onStart={beginUpdate}
                    onFinish={finishUpdate}
                    disabled={updating}
                  />
                ) : (
                  <p>
                    The host must enable TANCOMMERCE_CHECKOUT_BILLING_DESTINATION_INPUT for this
                    store tax policy.
                  </p>
                ))}
              {savedShippingBook?.addresses.length ? (
                <SavedShippingAddressPicker
                  book={savedShippingBook}
                  disabled={updating}
                  onApply={applySavedShippingAddress}
                />
              ) : null}
              {billingDestinationRequired && checkoutDestinationInputEnabled && (
                <CheckoutDestinationForm
                  key={JSON.stringify(savedCheckoutDestination)}
                  initialDestination={savedCheckoutDestination}
                  onStart={beginUpdate}
                  onFinish={finishUpdate}
                  disabled={updating}
                />
              )}
              {couponUnavailable && (
                <Button
                  variant="outline"
                  disabled={updating || couponBusy}
                  onClick={() => void updateCoupon(null)}
                >
                  {couponBusy ? "Removing…" : "Remove unavailable coupon"}
                </Button>
              )}
              {shippingMethodUnavailable && (
                <Button
                  variant="outline"
                  disabled={updating || shippingMethodBusy}
                  onClick={() => void clearUnavailableShippingMethod()}
                >
                  {shippingMethodBusy ? "Clearing…" : "Clear unavailable shipping method"}
                </Button>
              )}
              <p role="status" aria-live="polite">
                {notice}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button render={<a href="/" />}>Browse the catalog</Button>
                <Button variant="outline" render={<a href="/checkout/recovery" />}>
                  Recover a guest order
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      </StoreShell>
    );
  }
  const money = (amount: number, currency = review.currency) => (
    <PresentedMoney value={{ amount, currency }} />
  );
  const selectedChoice = paymentChoices.find(({ id }) => id === selectedPaymentChoice);
  async function startPayment(checkoutId: string, providerId?: string, explicitlySelected = false) {
    const payment = providerId
      ? await checkoutCommand(
          "tancommerceStartProviderCheckout",
          {
            checkoutId,
            customerEmail: email.trim(),
            ...(explicitlySelected ? { providerId } : null),
          },
          z.object({ url: z.url() }),
        )
      : await checkoutCommand(
          "tancommerceStartCheckout",
          {
            checkoutId,
            customerEmail: email.trim(),
            ...(explicitlySelected ? { paymentMethodSelected: true as const } : null),
          },
          z.object({ url: z.url() }),
        );
    window.location.assign(payment.url);
  }
  async function continueWithPaymentChoice(
    checkoutId: string,
    choice: CheckoutPaymentChoice,
    explicitlySelected = false,
  ) {
    if (choice.kind === "offline") {
      await startOfflinePayment(checkoutId, choice.method);
      return;
    }
    await startPayment(
      checkoutId,
      choice.kind === "provider" ? choice.providerId : undefined,
      explicitlySelected,
    );
  }
  async function updateCoupon(removeCode?: string | null) {
    if (!beginUpdate()) {
      return;
    }
    const remove = removeCode !== undefined;
    setCouponBusy(true);
    setNotice("");
    try {
      const result = await checkoutCommand(
        remove ? "tancommerceRemoveCoupon" : "tancommerceApplyCoupon",
        remove ? (removeCode ? { code: removeCode } : {}) : { code: couponCode },
        z.object({
          couponCode: z.string().optional(),
          couponCodes: z.array(z.string()).optional(),
        }),
      );
      setCouponCode("");
      const appliedCode = result.couponCodes?.at(-1) ?? result.couponCode;
      setNotice(
        remove
          ? removeCode
            ? `Coupon ${removeCode} removed.`
            : "All coupons removed."
          : `Coupon ${appliedCode} applied.`,
      );
      await router.invalidate();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Coupon could not be updated.");
    } finally {
      setCouponBusy(false);
      finishUpdate();
    }
  }
  async function applySavedShippingAddress(id: string) {
    if (!beginUpdate()) {
      return;
    }
    setNotice("");
    try {
      await checkoutCommand(
        "tancommerceUseMyShippingAddress",
        { id },
        z.object({ checkoutDestination }),
      );
      await router.invalidate();
      setNotice("Shipping destination updated.");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "The saved address could not be applied.");
    } finally {
      finishUpdate();
    }
  }

  async function updateCurrency(currency: string) {
    if (!beginUpdate()) {
      return;
    }
    setNotice("");
    try {
      await checkoutCommand(
        "tancommerceSetCartCurrency",
        { currency },
        z.object({ currency: z.literal(currency) }),
      );
      retry.current = undefined;
      saveCheckoutBookmark();
      setPaymentChoices([]);
      setPaymentChoicesReady(false);
      setSelectedPaymentChoice("");
      await router.invalidate();
      setNotice("Currency updated. Your totals have been refreshed.");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "The currency could not be updated.");
    } finally {
      finishUpdate();
    }
  }
  async function updateShippingMethod(shippingMethodId: string) {
    if (!beginUpdate()) {
      return;
    }
    setShippingMethodBusy(true);
    setNotice("");
    try {
      await saveShippingMethod({ data: { shippingMethodId } });
      setNotice("Shipping method saved. Your totals have been refreshed.");
      await router.invalidate();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Shipping method could not be saved.");
    } finally {
      setShippingMethodBusy(false);
      finishUpdate();
    }
  }
  async function clearUnavailableShippingMethod() {
    if (!beginUpdate()) {
      return;
    }
    setShippingMethodBusy(true);
    setNotice("");
    try {
      await saveShippingMethod({ data: { shippingMethodId: null } });
      setNotice("Unavailable shipping method cleared. Review your order again.");
      await router.invalidate();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Shipping method could not be cleared.");
    } finally {
      setShippingMethodBusy(false);
      finishUpdate();
    }
  }
  const showShippingStreet = Boolean(
    review.checkoutDestinationInputEnabled && review.acceptsShippingStreet,
  );

  async function submit() {
    if (
      !review ||
      "accountRequired" in review ||
      "currencyUnavailable" in review ||
      "couponUnavailable" in review ||
      "shippingMethodUnavailable" in review ||
      "billingDestinationRequired" in review
    ) {
      return;
    }
    if (review.taxDisplayUnavailable) {
      setNotice(review.taxDisplayMessage);
      return;
    }
    if (review.shippingMethodRequired) {
      setNotice("Select an available shipping method before continuing.");
      return;
    }
    if (!beginUpdate()) {
      return;
    }
    setBusy(true);
    setNotice("");
    try {
      const existing = retry.current ?? readCheckoutBookmark();
      if (existing?.version === review.version && existing.checkoutId && selectedPaymentChoice) {
        const choice = paymentChoices.find(({ id }) => id === selectedPaymentChoice);
        if (choice) {
          await continueWithPaymentChoice(existing.checkoutId, choice, true);
          return;
        }
      }
      const request =
        existing?.version === review.version
          ? existing
          : { version: review.version, requestId: crypto.randomUUID() };
      retry.current = request;
      saveCheckoutBookmark(request);
      const sendNote = noteSubmitted.current || Boolean(customerNote.trim());
      noteSubmitted.current = sendNote;
      const confirmation = await checkoutCommand(
        "tancommerceConfirmCheckout",
        {
          quoteVersion: review.version,
          requestId: request.requestId,
          ...(email.trim() ? { customerEmail: email.trim() } : null),
          ...(sendNote && customerNote.trim() ? { customerNote: customerNote.trim() } : null),
          ...(showShippingStreet && shippingLine1.trim()
            ? {
                shippingStreet: {
                  line1: shippingLine1.trim(),
                  ...(shippingLine2.trim() ? { line2: shippingLine2.trim() } : null),
                },
              }
            : null),
        },
        z.object({ id: z.string(), status: z.enum(["reserved", "completed"]) }),
      );
      const checkoutId = confirmation.id;
      retry.current = { ...request, checkoutId };
      saveCheckoutBookmark(retry.current);
      setConfirmedId(checkoutId);
      if (confirmation.status === "completed") {
        window.location.assign("/checkout/result?checkoutId=" + encodeURIComponent(checkoutId));
        return;
      }
      const offlineUrl = new URL(
        "/api/cms/v1/ops/tancommerceListOfflinePaymentMethods",
        window.location.origin,
      );
      offlineUrl.searchParams.set("input", JSON.stringify({ checkoutId }));
      const offlineResponse = await fetch(offlineUrl, {
        headers: { accept: "application/json" },
        cache: "no-store",
      });
      let offlineMethods: Array<z.infer<typeof availableOfflinePayment>> = [];
      if (offlineResponse.status !== 404) {
        const offlineBody: unknown = await offlineResponse.json();
        if (!offlineResponse.ok) {
          throw new CheckoutRequestError("Available offline payment methods could not be loaded.");
        }
        offlineMethods = z
          .object({ result: z.array(availableOfflinePayment) })
          .parse(offlineBody).result;
      }

      const providerUrl = new URL(
        "/api/cms/v1/ops/tancommerceListPaymentProviders",
        window.location.origin,
      );
      providerUrl.searchParams.set("input", JSON.stringify({ checkoutId }));
      const providerResponse = await fetch(providerUrl, {
        headers: { accept: "application/json" },
        cache: "no-store",
      });
      const choices: Array<CheckoutPaymentChoice> = [];
      if (providerResponse.status === 404) {
        // The default starter host uses native Stripe checkout when provider discovery is absent.
        choices.push({ id: "stripe-default", kind: "stripe", label: "Secure card payment" });
      } else {
        const providerBody: unknown = await providerResponse.json();
        if (!providerResponse.ok) {
          throw new CheckoutRequestError("Available payment methods could not be loaded.");
        }
        const providers = z.object({ result: z.array(availableProvider) }).safeParse(providerBody)
          .data?.result;
        if (!providers) {
          throw new CheckoutRequestError("Available payment methods could not be loaded.");
        }
        choices.push(
          ...providers.map((provider) => ({
            id: `provider:${provider.id}`,
            kind: "provider" as const,
            label: provider.label,
            providerId: provider.id,
          })),
        );
      }
      choices.push(
        ...offlineMethods.map((offline) => ({
          id: `offline:${offline.method}`,
          kind: "offline" as const,
          label: offline.title,
          description: offline.description,
          method: offline.method,
        })),
      );
      if (!choices.length) {
        throw new CheckoutRequestError("No payment method is available for this order.");
      }
      const selection = checkoutPaymentSelection(choices, review.requirePaymentSelection);
      if (selection.autoStart) {
        await continueWithPaymentChoice(checkoutId, choices[0]);
        return;
      }
      setPaymentChoices(choices);
      setPaymentChoicesReady(true);
      setSelectedPaymentChoice(selection.selectedId);
      setNotice("Choose a payment method to continue.");
    } catch (error) {
      if (error instanceof CheckoutRequestError && error.reason === "RESERVATION_EXPIRED") {
        retry.current = undefined;
        saveCheckoutBookmark();
      }
      setNotice(error instanceof Error ? error.message : "Checkout could not be started.");
    } finally {
      setBusy(false);
      finishUpdate();
    }
  }

  return (
    <StoreShell taxDisplayMessage={review.taxDisplayUnavailable ? review.taxDisplayMessage : ""}>
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 py-10 sm:py-16">
        <a href="/">Back to catalog</a>
        <h1 className="m-0 text-3xl font-semibold tracking-tight sm:text-4xl">Review your order</h1>
        <p className="m-0 text-muted-foreground">
          Check your items and total before{" "}
          {review.payableAmount === 0 ? "completing your order." : "continuing to secure payment."}
        </p>
        {(review.currencyChoices?.length ?? 0) > 0 && (
          <div className="flex flex-wrap items-center gap-3">
            <label htmlFor="checkout-currency">Currency</label>
            <select
              id="checkout-currency"
              className="rounded-md border bg-background px-3 py-2"
              value={review.currency}
              disabled={updating || Boolean(confirmedId)}
              onChange={(event) => void updateCurrency(event.currentTarget.value)}
            >
              <option value={review.currency}>{review.currency}</option>
              {review.currencyChoices?.map((currency) => (
                <option key={currency} value={currency}>
                  {currency}
                </option>
              ))}
            </select>
          </div>
        )}
        <Card aria-label="Order summary">
          <CardContent className="flex flex-col gap-4">
            <h2 className="m-0 text-lg font-semibold">Order summary</h2>
            <ul className="m-0 flex list-none flex-col gap-5 p-0">
              {review.items.map((item) => {
                const bundleLine = bundleCartLine(item.configuration);
                const displayAmount =
                  item.displayAmount === undefined
                    ? item.unitAmount * item.quantity + (item.lineAdjustment ?? 0)
                    : item.displayAmount;
                const afterCouponDisplayAmount =
                  item.afterCouponDisplayAmount === undefined
                    ? item.lineSubtotal
                    : item.afterCouponDisplayAmount;
                return (
                  <li key={item.variantId}>
                    <div className="flex items-start gap-4">
                      {item.image ? (
                        <ProductImage
                          src={item.image}
                          alt=""
                          width={96}
                          sizes="96px"
                          className="size-20 shrink-0 rounded-lg object-cover sm:size-24"
                        />
                      ) : (
                        <div
                          aria-hidden="true"
                          className="size-20 shrink-0 rounded-lg bg-muted sm:size-24"
                        />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap justify-between gap-2">
                          <strong>{item.title}</strong>
                          <strong>
                            {displayAmount === null ? (
                              "Price unavailable"
                            ) : (
                              <SalePrice
                                price={{ amount: displayAmount, currency: review.currency }}
                                regularPrice={
                                  typeof item.regularUnitAmount === "number"
                                    ? {
                                        amount:
                                          item.regularUnitAmount * item.quantity +
                                          (item.lineAdjustment ?? 0),
                                        currency: review.currency,
                                      }
                                    : undefined
                                }
                                suffix={review.priceDisplaySuffix}
                              />
                            )}
                          </strong>
                        </div>
                        {productAddOnSelectionLines(item.configuration).map(({ key, text }) => (
                          <p key={key} className="text-sm text-muted-foreground">
                            {text}
                          </p>
                        ))}
                        {Boolean(item.attributeLabels?.length) && (
                          <p className="text-sm text-muted-foreground">
                            {item.attributeLabels.join(" · ")}
                          </p>
                        )}
                        {item.lineSubtotal !==
                          item.unitAmount * item.quantity + (item.lineAdjustment ?? 0) &&
                          afterCouponDisplayAmount !== null && (
                            <p className="text-sm text-muted-foreground">
                              After coupons {money(afterCouponDisplayAmount)}
                            </p>
                          )}
                        <p className="text-sm text-muted-foreground">
                          {displayAmount === null ? (
                            `Tax-adjusted price unavailable · ${item.variantId}`
                          ) : (
                            <>
                              {money(displayAmount)} line total · {item.variantId}
                            </>
                          )}
                        </p>
                        {quantityGuidanceLines(
                          Object.hasOwn(review.quantityGuidance ?? {}, item.variantId)
                            ? (review.quantityGuidance?.[item.variantId] ?? null)
                            : null,
                        ).map((line) => (
                          <p key={line} className="text-sm text-muted-foreground">
                            {line}
                          </p>
                        ))}
                        {item.backorderNotice && (
                          <p role="status" className="text-sm text-muted-foreground">
                            Some or all of this quantity may be backordered. Final stock allocation
                            is checked when your order is placed.
                          </p>
                        )}
                        {bundleLine && !bundleLine.parent && (
                          <p className="text-sm text-muted-foreground">Part of a bundle</p>
                        )}
                        {bundleLine?.parent ? (
                          <div className="flex flex-wrap items-end gap-3">
                            <form
                              method="post"
                              action="/checkout/cart"
                              className="flex items-end gap-2"
                            >
                              <input type="hidden" name="bundleMode" value="resize" />
                              <input type="hidden" name="variantId" value={item.variantId} />
                              <label>
                                Bundle quantity{" "}
                                <input
                                  type="number"
                                  name="quantity"
                                  min="1"
                                  max="1000"
                                  defaultValue={bundleLine.quantity}
                                  required
                                  className="w-20 rounded-md border bg-background p-2"
                                />
                              </label>
                              <Button type="submit">Update bundle</Button>
                            </form>
                            <form method="post" action="/checkout/cart">
                              <input type="hidden" name="bundleMode" value="remove" />
                              <input type="hidden" name="variantId" value={item.variantId} />
                              <Button type="submit" variant="ghost">
                                Remove bundle
                              </Button>
                            </form>
                          </div>
                        ) : (
                          !bundleLine && (
                            <div className="flex flex-wrap items-end gap-3">
                              <CartAction
                                variantId={item.variantId}
                                showQuantity
                                initialQuantity={item.quantity}
                                editing
                              />
                              <form
                                method="post"
                                action="/checkout/cart"
                                aria-label={`Remove ${item.title} from cart`}
                              >
                                <input type="hidden" name="quantity" value="0" />
                                <Button
                                  variant="ghost"
                                  type="submit"
                                  name="variantId"
                                  value={item.variantId}
                                  aria-label={`Remove ${item.title}`}
                                >
                                  Remove
                                </Button>
                              </form>
                            </div>
                          )
                        )}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
            {review.priceChanges.length > 0 && (
              <section>
                <h2 className="m-0 text-lg font-semibold">Updated prices</h2>
                <ul>
                  {review.priceChanges.map((line) => (
                    <li key={line.variantId}>
                      {line.variantId} changed from{" "}
                      {money(line.previous.unitAmount, line.previous.currency)} to{" "}
                      {money(line.current.unitAmount, line.current.currency)}
                    </li>
                  ))}
                </ul>
              </section>
            )}
            <section aria-labelledby="checkout-coupon-heading" className="flex flex-col gap-3">
              <h2 id="checkout-coupon-heading" className="m-0 text-lg font-semibold">
                Coupon code
              </h2>
              {(review.coupons ?? (review.coupon ? [review.coupon] : [])).map((coupon) => (
                <div key={coupon.code} className="flex items-center justify-between gap-3">
                  <p className="m-0 text-sm text-muted-foreground">
                    {coupon.code} saves {money(coupon.discount)} on this order.
                  </p>
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={updating || couponBusy}
                    onClick={() => void updateCoupon(coupon.code)}
                  >
                    Remove {coupon.code}
                  </Button>
                </div>
              ))}
              <div className="flex flex-wrap items-end gap-3">
                <Field className="min-w-56 flex-1">
                  <FieldLabel htmlFor="checkout-coupon-code">Enter a coupon code</FieldLabel>
                  <Input
                    id="checkout-coupon-code"
                    name="couponCode"
                    autoComplete="off"
                    maxLength={64}
                    value={couponCode}
                    onChange={(event) => setCouponCode(event.currentTarget.value)}
                    aria-describedby="checkout-coupon-help"
                  />
                  <FieldDescription id="checkout-coupon-help">
                    Coupon availability and discount are checked by the store.
                  </FieldDescription>
                </Field>
                <Button
                  type="button"
                  variant="outline"
                  disabled={updating || couponBusy || !couponCode.trim()}
                  onClick={() => void updateCoupon()}
                >
                  {couponBusy ? "Checking…" : "Apply coupon"}
                </Button>
                {(review.coupons?.length ?? (review.coupon ? 1 : 0)) > 1 && (
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={updating || couponBusy}
                    onClick={() => void updateCoupon(null)}
                  >
                    Remove all coupons
                  </Button>
                )}
              </div>
            </section>
            {review.abandonedCartEnabled && <CartReminderConsent />}
            {review.savedShippingBook?.addresses.length ? (
              <SavedShippingAddressPicker
                book={review.savedShippingBook}
                disabled={updating}
                onApply={applySavedShippingAddress}
              />
            ) : null}
            {review.checkoutDestinationInputEnabled && (
              <CheckoutDestinationForm
                key={JSON.stringify(review.checkoutDestination)}
                initialDestination={review.checkoutDestination}
                onStart={beginUpdate}
                onFinish={finishUpdate}
                disabled={updating}
              />
            )}
            {review.billingDestinationInputEnabled && (
              <BillingLocationForm
                initialDestination={review.billingDestination}
                onStart={beginUpdate}
                onFinish={finishUpdate}
                disabled={updating}
              />
            )}
            {review.shippingMethodSelectionEnabled && (
              <section
                aria-labelledby="checkout-shipping-method-heading"
                className="flex flex-col gap-3 border-t border-border pt-4"
              >
                <h2 id="checkout-shipping-method-heading" className="m-0 text-lg font-semibold">
                  Shipping method
                </h2>
                <p className="m-0 text-sm text-muted-foreground">
                  Choose a delivery or pickup method for this destination. The store rechecks its
                  availability and price before payment.
                </p>
                {review.shippingMethods.length > 0 ? (
                  <fieldset className="flex flex-col gap-3 border-0 p-0">
                    <legend className="sr-only">Available shipping methods</legend>
                    {review.shippingMethods.map((method) => (
                      <label
                        key={method.id}
                        htmlFor={`checkout-shipping-method-${method.id}`}
                        className="flex cursor-pointer items-center justify-between gap-4 rounded-md border border-border p-3"
                      >
                        <span className="flex items-center gap-3">
                          <input
                            id={`checkout-shipping-method-${method.id}`}
                            type="radio"
                            name="shippingMethodId"
                            value={method.id}
                            checked={review.selectedShippingMethodId === method.id}
                            disabled={updating || shippingMethodBusy || busy}
                            onChange={() => void updateShippingMethod(method.id)}
                          />
                          <span>
                            {method.name}
                            {method.pickup?.location && (
                              <span className="block">{method.pickup.location}</span>
                            )}
                            {method.pickup?.hours && (
                              <span className="block">{method.pickup.hours}</span>
                            )}
                            {method.pickup?.instructions && (
                              <span className="block">{method.pickup.instructions}</span>
                            )}
                          </span>
                        </span>
                        <span>{money(method.amount, method.currency)}</span>
                      </label>
                    ))}
                  </fieldset>
                ) : (
                  <p role="status" className="m-0 text-sm text-muted-foreground">
                    {review.unsupportedShippingMethodCount > 0
                      ? "Other configured shipping methods need a host rate resolver and selection screen."
                      : "No shipping methods are currently available for this cart and destination."}
                  </p>
                )}
              </section>
            )}
            {review.shippingMethodRequired && !review.shippingMethodSelectionEnabled && (
              <p role="alert" className="m-0 border-t border-border pt-4 text-sm">
                This checkout requires a shipping method. Enable the destination form and provide a
                host policy before shoppers can continue.
              </p>
            )}
            {orderQuantityGuidanceLines(review.orderQuantityGuidance ?? null, review.currency).map(
              (line) => (
                <p key={line} className="m-0 text-sm text-muted-foreground">
                  {line}
                </p>
              ),
            )}
            <dl className="m-0 grid grid-cols-[1fr_auto] gap-x-4 gap-y-3 border-t border-border pt-4 [&_dd]:m-0 [&_dd]:text-right">
              <dt>Subtotal</dt>
              <dd>
                {review.taxDisplayUnavailable
                  ? "Unavailable"
                  : money(review.displaySubtotal ?? review.subtotal)}
              </dd>
              {review.shippingRequired && (
                <>
                  <dt>Shipping</dt>
                  <dd>
                    {review.shippingMethodRequired
                      ? "Select a method to calculate"
                      : review.taxDisplayUnavailable
                        ? "Unavailable"
                        : money(review.displayShippingAmount ?? review.adjustments.shipping)}
                    {review.adjustments.shippingPackages && (
                      <ul aria-label="Shipping packages">
                        {review.adjustments.shippingPackages.map(
                          ({ id, amount: packageAmount }) => (
                            <li key={id}>
                              {id} · {money(packageAmount, review.currency)}
                            </li>
                          ),
                        )}
                      </ul>
                    )}
                  </dd>
                </>
              )}
              <CheckoutFeeRows
                currency={review.currency}
                fees={review.adjustments.fees ?? []}
                amounts={review.displayFeeAmounts ?? {}}
                available={!review.taxDisplayUnavailable}
              />
              <dt>Discount</dt>
              <dd>
                {review.taxDisplayUnavailable
                  ? "Unavailable"
                  : money(review.displayDiscount ?? review.adjustments.discount)}
              </dd>
              <CheckoutTaxRows
                currency={review.currency}
                lines={review.taxDisplayLines ?? [{ label: "Tax", amount: review.adjustments.tax }]}
                inclusive={review.taxDisplayCart === "inclusive"}
              />
              <dt>Total</dt>
              <dd>
                <strong>{money(review.payableAmount)}</strong>
              </dd>
            </dl>
          </CardContent>
        </Card>
        <LinkedProducts title="You may also need" products={review.crossSells} />
        <form
          className="flex flex-col items-start gap-4"
          method="post"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="checkout-email">Email address</FieldLabel>
              <Input
                id="checkout-email"
                name="email"
                type="email"
                autoComplete="email"
                spellCheck={false}
                required
                maxLength={254}
                aria-describedby="checkout-email-description"
                value={email}
                onChange={(event) => setEmail(event.currentTarget.value)}
              />
              <FieldDescription id="checkout-email-description">
                This email is checked against coupon restrictions, prefilled for secure payment, and
                saved with a completed order.
              </FieldDescription>
            </Field>
            {showShippingStreet && (
              <>
                <Field>
                  <FieldLabel htmlFor="checkout-shipping-line1">Delivery street address</FieldLabel>
                  <Input
                    id="checkout-shipping-line1"
                    autoComplete="section-shipping shipping address-line1"
                    maxLength={200}
                    required={Boolean(shippingLine2.trim())}
                    disabled={Boolean(confirmedId)}
                    value={shippingLine1}
                    onChange={(event) => setShippingLine1(event.currentTarget.value)}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="checkout-shipping-line2">
                    Apartment, suite, etc. (optional)
                  </FieldLabel>
                  <Input
                    id="checkout-shipping-line2"
                    autoComplete="section-shipping shipping address-line2"
                    maxLength={200}
                    disabled={Boolean(confirmedId)}
                    value={shippingLine2}
                    onChange={(event) => setShippingLine2(event.currentTarget.value)}
                  />
                </Field>
              </>
            )}
            <Field>
              <FieldLabel htmlFor="checkout-note">Order notes (optional)</FieldLabel>
              <textarea
                id="checkout-note"
                name="customerNote"
                maxLength={1000}
                disabled={Boolean(confirmedId)}
                value={customerNote}
                onChange={(event) => setCustomerNote(event.currentTarget.value)}
                aria-describedby="checkout-note-description"
                className="min-h-20 rounded-md border border-input bg-background p-2"
              />
              <FieldDescription id="checkout-note-description">
                Add instructions for the store about this order before confirming checkout.
              </FieldDescription>
            </Field>
            {paymentChoicesReady && paymentChoices.length > 0 && (
              <Field>
                <FieldLabel htmlFor="checkout-payment-choice">Payment method</FieldLabel>
                <select
                  id="checkout-payment-choice"
                  name="paymentChoice"
                  required
                  value={selectedPaymentChoice}
                  aria-describedby="checkout-payment-choice-description"
                  onChange={(event) => setSelectedPaymentChoice(event.currentTarget.value)}
                  className="min-h-10 rounded-md border border-input bg-background px-3"
                >
                  <option value="" disabled>
                    Choose a payment method
                  </option>
                  {paymentChoices.map((choice) => (
                    <option key={choice.id} value={choice.id}>
                      {choice.label}
                    </option>
                  ))}
                </select>
                <FieldDescription id="checkout-payment-choice-description">
                  {selectedChoice?.kind === "offline"
                    ? selectedChoice.description
                    : "Payment methods are selected by the store and depend on your order currency."}
                </FieldDescription>
              </Field>
            )}
          </FieldGroup>
          {review.privacyNotice && (
            <p className="whitespace-pre-wrap text-sm text-muted-foreground">
              {review.privacyNotice}
            </p>
          )}
          <div className="flex flex-wrap gap-3">
            <Button
              type="submit"
              disabled={
                busy ||
                updating ||
                couponBusy ||
                (paymentChoicesReady && !selectedPaymentChoice) ||
                Boolean(review.shippingMethodRequired) ||
                Boolean(review.taxDisplayUnavailable)
              }
              data-agent-confirm={
                review.payableAmount === 0
                  ? "Completes this order without payment"
                  : "Starts payment for this order"
              }
            >
              {busy
                ? review.payableAmount === 0
                  ? "Completing order…"
                  : "Preparing checkout…"
                : review.payableAmount === 0
                  ? "Complete order"
                  : paymentChoicesReady
                    ? "Continue with selected method"
                    : "Continue to secure payment"}
            </Button>
            <Button
              variant="outline"
              type="button"
              disabled={updating || busy || couponBusy}
              onClick={() => void router.invalidate()}
            >
              Refresh prices
            </Button>
          </div>
        </form>
        <p role="status">{notice}</p>
        {notice && confirmedId && (
          <a href={"/checkout/result?checkoutId=" + encodeURIComponent(confirmedId)}>
            Check payment status
          </a>
        )}
      </div>
    </StoreShell>
  );
}
