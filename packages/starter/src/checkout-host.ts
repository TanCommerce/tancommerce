import { parseAddOnForm } from "./product-add-ons.ts";
import { parseBundleForm } from "./bundle-storefront.ts";
import type { CompatibleCatalogApi } from "./catalog-api.ts";
import { z } from "zod";
import { createCmsApiHandler } from "@tanstack/cms-api/http";
import { getMailAdapter, handleGuestOrderRecovery, noopMailAdapter } from "tancommerce";
import type { ShopperAddress, ShopperAddressKind } from "tancommerce";
import { createShopperCookie, getShopperIdentity, shopperOwner } from "./shopper-session.ts";

export function siteOrigin() {
  return URL.parse(process.env.TANCOMMERCE_SITE_ORIGIN ?? "")?.origin;
}

export function recoveryOptions() {
  const origin = siteOrigin();
  const lookupKey = process.env.TANCOMMERCE_RECOVERY_KEY;
  return origin?.startsWith("https://") && lookupKey ? { origin, lookupKey } : undefined;
}

export function abandonedCartOptions() {
  const origin = siteOrigin();
  const setting = process.env.TANCOMMERCE_ABANDONED_CART;
  return origin?.startsWith("https://") &&
    (setting === undefined || setting === "true") &&
    getMailAdapter() !== noopMailAdapter
    ? { origin }
    : undefined;
}

export async function restoreAbandonedCart(request: Request) {
  const config = abandonedCartOptions();
  if (!config || request.headers.get("origin") !== config.origin) {
    return new Response(null, { status: 403 });
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return new Response(null, { status: 400 });
  }
  const parsed = z
    .strictObject({
      token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
      optOut: z.boolean(),
    })
    .safeParse(body);
  if (!parsed.success) {
    return new Response(null, { status: 400 });
  }
  const identity = parsed.data.optOut ? null : await getShopperIdentity(request);
  const cookie = !parsed.data.optOut && !identity ? createShopperCookie(request) : null;
  if (!parsed.data.optOut && !identity && !cookie) {
    return new Response(null, { status: 503 });
  }
  const result = await cmsCheckoutRequest(
    request,
    "tancommerceRedeemAbandonedCart",
    parsed.data,
    "POST",
    cookie?.token,
  );
  const headers = new Headers({ "cache-control": "private, no-store" });
  if (result.ok && cookie) {
    headers.set("set-cookie", cookie.header);
  }
  return new Response(null, { status: result.ok ? 204 : result.status, headers });
}

type CheckoutDestinationInput = {
  country: string;
  region?: string;
  postcode?: string;
  city?: string;
};

type CheckoutOperationValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | ReadonlyArray<CheckoutOperationValue>
  | { readonly [key: string]: CheckoutOperationValue };
type CheckoutOperationInput = { readonly [key: string]: CheckoutOperationValue };

export function guestRecoveryRequest(request: Request) {
  const options = recoveryOptions();
  return options ? handleGuestOrderRecovery(request, options) : new Response(null, { status: 503 });
}

export function cmsCheckoutRequest(
  request: Request,
  operation: string,
  input: CheckoutOperationInput,
  method: "GET" | "POST" = "GET",
  cookie?: string,
) {
  const url = new URL("/api/cms/v1/ops/" + operation, siteOrigin() ?? request.url);
  const headers = new Headers(request.headers);
  if (cookie) {
    const previous = (headers.get("cookie") ?? "")
      .split(";")
      .map((part) => part.trim())
      .filter((part) => part && !part.startsWith("tancommerce-shopper="));
    headers.set("cookie", [...previous, cookie].join("; "));
  }
  // Preserve the caller's cookies and Origin through the CMS API.
  const handler = createCmsApiHandler();
  if (method === "GET") {
    url.searchParams.set("input", JSON.stringify(input));
    return handler(new Request(url, { headers }));
  }
  headers.set("content-type", "application/json");
  return handler(new Request(url, { method: "POST", headers, body: JSON.stringify(input) }));
}

export function setCheckoutDestination(
  request: Request,
  destination: CheckoutDestinationInput | null,
) {
  const origin = siteOrigin() ?? new URL(request.url).origin;
  if (request.headers.get("origin") !== origin) {
    return Promise.resolve(new Response(null, { status: 403 }));
  }
  return cmsCheckoutRequest(request, "tancommerceSetCheckoutDestination", { destination }, "POST");
}

export function setCheckoutBillingDestination(
  request: Request,
  destination: CheckoutDestinationInput | null,
) {
  const origin = siteOrigin() ?? new URL(request.url).origin;
  if (request.headers.get("origin") !== origin) {
    return Promise.resolve(new Response(null, { status: 403 }));
  }
  return cmsCheckoutRequest(
    request,
    "tancommerceSetCheckoutBillingDestination",
    { destination },
    "POST",
  );
}

export function setCheckoutShippingMethod(request: Request, shippingMethodId: string | null) {
  const origin = siteOrigin() ?? new URL(request.url).origin;
  if (request.headers.get("origin") !== origin) {
    return Promise.resolve(new Response(null, { status: 403 }));
  }
  return cmsCheckoutRequest(
    request,
    "tancommerceSetCheckoutShippingMethod",
    { shippingMethodId },
    "POST",
  );
}

export function saveShopperAddress(
  request: Request,
  kind: ShopperAddressKind,
  address: ShopperAddress | null,
) {
  const origin = siteOrigin() ?? new URL(request.url).origin;
  if (request.headers.get("origin") !== origin) {
    return Promise.resolve(new Response(null, { status: 403 }));
  }
  return cmsCheckoutRequest(request, "tancommerceSaveMyAddress", { kind, address }, "POST");
}

export async function addToCart(request: Request) {
  const origin = siteOrigin() ?? new URL(request.url).origin;
  if (request.headers.get("origin") !== origin) {
    return new Response(null, { status: 403 });
  }
  const { readAddOnCartForm, stageAddOnFormUploads } =
    await import("./product-add-on-uploads.server.ts");
  let form: FormData;
  try {
    form = await readAddOnCartForm(request);
  } catch {
    return new Response("Invalid or oversized form.", { status: 400 });
  }
  const bundle = parseBundleForm(form);
  if (bundle === null) {
    return new Response("Invalid bundle selection.", { status: 400 });
  }
  if (bundle && !(await import("./bundle-storefront.server.ts")).storefrontBundlesEnabled()) {
    return new Response("Bundles are unavailable.", { status: 404 });
  }
  const groupId = form.get("groupId");
  if (bundle && groupId !== null) {
    return new Response("Combined product options are unavailable.", { status: 400 });
  }
  let groupedInput:
    | { groupId: string; selections: Array<{ variantId: string; quantity: number }> }
    | undefined;
  if (groupId !== null) {
    const entries = [...form.entries()].filter(([key]) => key.startsWith("groupQuantity:"));
    if (typeof groupId !== "string" || !groupId || groupId.length > 200 || entries.length > 100) {
      return new Response("Invalid grouped selection.", { status: 400 });
    }
    const selections: Array<{ variantId: string; quantity: number }> = [];
    for (const [key, value] of entries) {
      const variantId = key.slice("groupQuantity:".length);
      if (
        !variantId ||
        variantId.length > 200 ||
        typeof value !== "string" ||
        !/^\d+$/.test(value) ||
        !Number.isSafeInteger(Number(value))
      ) {
        return new Response("Invalid grouped selection.", { status: 400 });
      }
      if (Number(value) > 0) {
        selections.push({ variantId, quantity: Number(value) });
      }
    }
    if (!selections.length || new Set(entries.map(([key]) => key)).size !== entries.length) {
      return new Response("Choose at least one product.", { status: 400 });
    }
    groupedInput = { groupId, selections };
  }
  let variantId = form.get("variantId");
  let attributeTermIds: Array<string> | undefined;
  if (!bundle && !groupedInput && variantId === null) {
    const productId = form.get("productId");
    const terms = form.getAll("attributeTermId");
    if (
      typeof productId !== "string" ||
      !productId ||
      productId.length > 200 ||
      !terms.length ||
      terms.length > 100 ||
      !terms.every(
        (term): term is string => typeof term === "string" && term.length > 0 && term.length <= 200,
      )
    ) {
      return new Response("Invalid variation selection.", { status: 400 });
    }
    const api: CompatibleCatalogApi = await import("tancommerce/catalog");
    const selection = await api.resolveCatalogVariation?.(productId, terms);
    if (!selection) {
      return new Response("This variation is unavailable. Please choose again.", { status: 409 });
    }
    if (selection.requiresSelection) {
      attributeTermIds = terms;
    }
    variantId = selection.id;
  }
  const rawQuantity = form.get("quantity");
  if (
    (!bundle && !groupedInput && typeof variantId !== "string") ||
    (rawQuantity !== null && (typeof rawQuantity !== "string" || !/^\d+$/.test(rawQuantity)))
  ) {
    return new Response(null, { status: 400 });
  }
  const quantity = rawQuantity === null ? 1 : Number(rawQuantity);
  if (!Number.isSafeInteger(quantity)) {
    return new Response(null, { status: 400 });
  }
  let identity: Awaited<ReturnType<typeof getShopperIdentity>>;
  try {
    identity = await getShopperIdentity(request);
  } catch {
    return new Response("Shopper sessions are unavailable.", { status: 503 });
  }
  const cookie = identity?.kind === "account" ? null : createShopperCookie(request);
  if (!identity && !cookie) {
    return new Response("Shopper sessions are unavailable.", { status: 503 });
  }
  const owner =
    identity?.owner ??
    (cookie ? shopperOwner(new Request(request.url, { headers: { cookie: cookie.token } })) : null);
  if (!owner || !(await stageAddOnFormUploads(form, owner))) {
    return new Response("Product add-on upload is unavailable.", { status: 400 });
  }
  const addOns = parseAddOnForm(form);
  if (!addOns) {
    return new Response("Invalid product add-ons.", { status: 400 });
  }
  if ((bundle || groupId !== null) && addOns.length) {
    return new Response("Combined product options are unavailable.", { status: 400 });
  }
  let bundleSelection:
    | Array<{ key: string; variantId: string; quantity: number; attributeTermIds?: Array<string> }>
    | undefined;
  if (bundle?.mode === "add" || bundle?.mode === "edit") {
    bundleSelection = [];
    const api: CompatibleCatalogApi = await import("tancommerce/catalog");
    for (const entry of bundle.selection) {
      if ("variantId" in entry) {
        bundleSelection.push(entry);
        continue;
      }
      const resolved = await api.resolveCatalogVariation?.(entry.productId, entry.attributeTermIds);
      if (!resolved) {
        return new Response("This bundle variation is unavailable. Please choose again.", {
          status: 409,
        });
      }
      bundleSelection.push({
        key: entry.key,
        variantId: resolved.id,
        quantity: entry.quantity,
        ...(resolved.requiresSelection ? { attributeTermIds: entry.attributeTermIds } : null),
      });
    }
  }
  const response = await cmsCheckoutRequest(
    request,
    bundle
      ? bundle.mode === "add"
        ? "tancommerceAddCartBundle"
        : bundle.mode === "edit"
          ? "tancommerceEditCartBundle"
          : bundle.mode === "resize"
            ? "tancommerceSetCartBundleQuantity"
            : "tancommerceRemoveCartBundle"
      : groupedInput
        ? "tancommerceAddGroupedCartItems"
        : "tancommerceSetCartItem",
    bundle
      ? bundle.mode === "add"
        ? { productId: bundle.productId, quantity: bundle.quantity, selection: bundleSelection }
        : bundle.mode === "edit"
          ? { variantId: bundle.variantId, quantity: bundle.quantity, selection: bundleSelection }
          : bundle.mode === "resize"
            ? { variantId: bundle.variantId, quantity: bundle.quantity }
            : { variantId: bundle.variantId }
      : (groupedInput ?? {
          variantId: typeof variantId === "string" ? variantId : "",
          quantity,
          ...(attributeTermIds ? { attributeTermIds } : null),
          ...(addOns.length ? { configuration: { "product-add-ons": addOns } } : null),
        }),
    "POST",
    cookie?.token,
  );
  if (!response.ok) {
    return response;
  }
  // Navigation is advisory and never changes the completed cart mutation.
  let redirectAfterAdd = false;
  try {
    const navigation = await cmsCheckoutRequest(request, "tancommerceGetCartNavigation", {});
    if (navigation.ok) {
      const body: unknown = await navigation.json();
      const parsed = z
        .object({ result: z.object({ redirectAfterAdd: z.boolean() }) })
        .safeParse(body);
      redirectAfterAdd = parsed.success && parsed.data.result.redirectAfterAdd;
    }
  } catch {
    // Keep the existing cart on screen if navigation settings are unavailable.
  }
  const headers = new Headers({ "cache-control": "private, no-store" });
  if (cookie) {
    headers.set("set-cookie", cookie.header);
  }
  if (request.headers.get("accept") === "application/json") {
    headers.set("content-type", "application/json");
    return new Response(JSON.stringify({ redirectAfterAdd }), { status: 200, headers });
  }
  let destination = "/checkout";
  if (!redirectAfterAdd && bundle?.mode !== "edit") {
    const referer = URL.parse(request.headers.get("referer") ?? "");
    if (
      referer?.origin === origin &&
      referer.pathname.startsWith("/") &&
      !referer.pathname.startsWith("//")
    ) {
      destination = referer.pathname + referer.search;
    }
  }
  headers.set("location", destination);
  return new Response(null, { status: 303, headers });
}
