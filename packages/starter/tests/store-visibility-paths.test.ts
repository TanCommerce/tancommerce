import { expect, it } from "vite-plus/test";
import { isProviderCallback } from "../src/store-visibility-paths.ts";

it("only bypasses visibility for signed callback POST routes", () => {
  for (const path of [
    "/api/stripe/webhook",
    "/api/stripe/billing",
    "/api/paystack/webhook",
    "/api/flutterwave/webhook",
    "/api/shipping/webhook/carrier",
  ]) {
    expect(
      isProviderCallback(new Request("https://store.example" + path, { method: "POST" })),
    ).toBe(true);
    expect(isProviderCallback(new Request("https://store.example" + path))).toBe(false);
  }
  for (const path of [
    "/api/cms/v1/ops/tancommerceGetCart",
    "/api/stripe/webhook/extra",
    "/admin",
    "/checkout",
    "/internal/demo/reset",
  ]) {
    expect(
      isProviderCallback(new Request("https://store.example" + path, { method: "POST" })),
    ).toBe(false);
  }
});
