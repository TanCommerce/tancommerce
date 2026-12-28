import { z } from "zod";

const version = "2026-04-08";
const capabilities = {
  "dev.ucp.shopping.catalog.search": "catalog_search",
  "dev.ucp.shopping.catalog.lookup": "catalog_lookup",
  "dev.ucp.shopping.cart": "cart",
  "dev.ucp.shopping.checkout": "checkout",
} as const;

const httpsUrl = z.url().refine((value) => {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash;
  } catch {
    return false;
  }
});
const schema = z.strictObject({
  enabled: z.boolean(),
  merchantConsent: z.boolean(),
  guestCheckout: z.boolean(),
  storeOrigin: httpsUrl,
  restEndpoint: httpsUrl,
  verifiedCapabilities: z
    .array(
      z.enum([
        "dev.ucp.shopping.catalog.search",
        "dev.ucp.shopping.catalog.lookup",
        "dev.ucp.shopping.cart",
        "dev.ucp.shopping.checkout",
      ]),
    )
    .max(4),
});

/**
 * Build a discovery document for a host that has independently verified its
 * routes. No route is installed or published by this function.
 */
export function buildUcpDiscoveryProfile(input: z.input<typeof schema>) {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    return { status: "invalid_configuration" } as const;
  }
  const config = parsed.data;
  if (!config.enabled || !config.merchantConsent) {
    return { status: "disabled" } as const;
  }
  const origin = new URL(config.storeOrigin);
  const endpoint = new URL(config.restEndpoint);
  if (origin.pathname !== "/" || endpoint.origin !== origin.origin || endpoint.pathname === "/") {
    return { status: "invalid_configuration" } as const;
  }
  const advertised = config.verifiedCapabilities.filter(
    (capability) => capability !== "dev.ucp.shopping.checkout" || config.guestCheckout,
  );
  if (!advertised.length || new Set(advertised).size !== advertised.length) {
    return { status: "no_verified_capabilities" } as const;
  }
  const declarations = Object.fromEntries(
    advertised.map((name) => [
      name,
      [
        {
          version,
          spec:
            "https://ucp.dev/2026-04-08/specification/" +
            (name.includes("catalog.")
              ? "catalog/" + (name.endsWith("search") ? "search" : "lookup")
              : capabilities[name] === "cart"
                ? "cart"
                : "checkout"),
          schema: "https://ucp.dev/2026-04-08/schemas/shopping/" + capabilities[name] + ".json",
        },
      ],
    ]),
  );
  return {
    status: "ready",
    profile: {
      ucp: {
        version,
        services: {
          "dev.ucp.shopping": [
            {
              version,
              spec: "https://ucp.dev/2026-04-08/specification/overview",
              transport: "rest",
              endpoint: endpoint.href,
              schema: "https://ucp.dev/2026-04-08/services/shopping/rest.openapi.json",
            },
          ],
        },
        capabilities: declarations,
        payment_handlers: {},
      },
    },
  } as const;
}
