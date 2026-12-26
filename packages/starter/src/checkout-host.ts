import type { CompatibleCatalogApi } from "./catalog-api.ts";
import { z } from "zod";
import { createCmsApiHandler } from "@tanstack/cms-api/http";
import { getMailAdapter, handleGuestOrderRecovery, noopMailAdapter } from "tancommerce";
import type { ShopperAddress, ShopperAddressKind } from "tancommerce";
import { createShopperCookie, getShopperIdentity } from "./shopper-session.ts";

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
  const form = await request.formData();
  let variantId = form.get("variantId");
  if (variantId === null) {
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
      return new Response("This variation cannot yet be added with saved attribute selections.", {
        status: 409,
      });
    }
    variantId = selection.id;
  }
  const rawQuantity = form.get("quantity");
  if (
    typeof variantId !== "string" ||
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
  const response = await cmsCheckoutRequest(
    request,
    "tancommerceSetCartItem",
    { variantId, quantity },
    "POST",
    cookie?.token,
  );
  if (!response.ok) {
    return response;
  }
  const headers = new Headers({ location: "/checkout", "cache-control": "private, no-store" });
  if (cookie) {
    headers.set("set-cookie", cookie.header);
  }
  return new Response(null, { status: 303, headers });
}
