import { afterEach, expect, it, vi } from "vite-plus/test";
import { createShopperCookie } from "../src/shopper-session.ts";

afterEach(() => vi.unstubAllEnvs());

it("sets a secure shopper cookie when an HTTPS storefront is behind an HTTP proxy", () => {
  vi.stubEnv("TANCOMMERCE_SITE_ORIGIN", "https://store.example.test");
  vi.stubEnv("TANCOMMERCE_SHOPPER_SECRET", "test-shopper-secret-at-least-32-characters");
  expect(createShopperCookie(new Request("http://container/checkout/cart"))?.header).toContain(
    "; Secure",
  );
});
