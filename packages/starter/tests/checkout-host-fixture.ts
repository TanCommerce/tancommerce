import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeStore, commitDocument, systemContext } from "@tanstack/cms-core/server";
import { afterEach, beforeEach, expect, vi } from "vite-plus/test";
import { z } from "zod";
import { addToCart, cmsCheckoutRequest } from "../src/checkout-host.ts";
import { createStorefrontCms } from "../src/checkout-server.ts";

export const origin = "https://store.example.test";
export const context = systemContext("inspect checkout through the starter CMS host");
let dataDir: string | undefined;

beforeEach(async () => {
  vi.stubEnv("TANCOMMERCE_SITE_ORIGIN", origin);
  vi.stubEnv("TANCOMMERCE_SHOPPER_SECRET", "testing-only-storefront-cookie-signing-key");
  dataDir = await mkdtemp(join(tmpdir(), "tancommerce-starter-checkout-"));
  createStorefrontCms({
    dataDir,
    roles: { recovery: [] },
    authorizeCheckoutRecovery: (session) => session.user?.id === "granted",
    auth: {
      getUser: ({ request }) => {
        const cookie = request?.headers.get("cookie");
        if (
          cookie !== "test-staff=admin" &&
          cookie !== "test-staff=editor" &&
          cookie !== "test-staff=granted"
        ) {
          return null;
        }
        return {
          id: cookie.slice("test-staff=".length),
          name: "Staff",
          email: "staff@example.test",
          role:
            cookie === "test-staff=admin"
              ? "admin"
              : cookie === "test-staff=granted"
                ? "recovery"
                : "editor",
        };
      },
    },
  });
  await commitDocument("product", "mug", { title: "Mug", published: true });
  await commitDocument("product_variant", "sand", {
    product: "mug",
    priceCents: 2300,
    currency: "USD",
    inventory: 1,
    sku: "SAND",
    published: true,
  });
}, 30_000);

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await closeStore();
  if (dataDir) {
    await rm(dataDir, { recursive: true, force: true });
  }
}, 30_000);

export function cmsOperation(
  name: string,
  input: Record<string, string | number>,
  cookie: string,
  method: "GET" | "POST" = "GET",
) {
  const headers = { origin, cookie };
  return cmsCheckoutRequest(new Request(origin + "/checkout", { headers }), name, input, method);
}

export async function createCart() {
  const added = await addToCart(
    new Request(origin + "/checkout/cart", {
      method: "POST",
      headers: { origin },
      body: new URLSearchParams({ variantId: "sand" }),
    }),
  );
  expect(added.status).toBe(303);
  expect(added.headers.get("location")).toBe("/checkout");
  return z.string().parse(added.headers.get("set-cookie")).split(";")[0];
}

export async function confirmCart(cookie: string) {
  const quoted = await cmsOperation("tancommerceGetCheckoutQuote", {}, cookie);
  const { result } = z
    .object({ result: z.object({ version: z.string() }) })
    .parse(await quoted.json());
  const confirmed = await cmsOperation(
    "tancommerceConfirmCheckout",
    { quoteVersion: result.version, requestId: randomUUID() },
    cookie,
    "POST",
  );
  expect(confirmed.status).toBe(200);
  return z.object({ result: z.object({ id: z.string() }) }).parse(await confirmed.json()).result.id;
}
