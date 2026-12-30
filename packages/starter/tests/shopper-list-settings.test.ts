import { afterEach, expect, it, vi } from "vite-plus/test";
import { storefrontShopperListsEnabled } from "../src/shopper-list-settings.server.ts";

afterEach(() => vi.unstubAllEnvs());

it("enables lists only for the explicit setting, independently of Save for Later", () => {
  vi.stubEnv("TANCOMMERCE_SAVE_FOR_LATER", "true");
  vi.stubEnv("TANCOMMERCE_SHOPPER_LISTS", "false");
  expect(storefrontShopperListsEnabled()).toBe(false);
  vi.stubEnv("TANCOMMERCE_SHOPPER_LISTS", "true");
  vi.stubEnv("TANCOMMERCE_SAVE_FOR_LATER", "false");
  expect(storefrontShopperListsEnabled()).toBe(true);
});
