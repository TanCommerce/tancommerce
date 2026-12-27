import { expect, it } from "vite-plus/test";
import { hasDynamicPriceDisplaySuffix, priceDisplaySuffixSchema } from "../src/tax-display.ts";

it("accepts literal and supported repeated tax tokens and rejects unknown or malformed tokens", () => {
  for (const suffix of [
    "",
    " incl. tax",
    "{price_including_tax} / {price_excluding_tax} / {price_including_tax}",
  ]) {
    expect(priceDisplaySuffixSchema.safeParse(suffix).success).toBe(true);
  }
  expect(hasDynamicPriceDisplaySuffix("{price_excluding_tax}")).toBe(true);
  expect(hasDynamicPriceDisplaySuffix(" incl. tax")).toBe(false);
  for (const suffix of [
    "{unknown}",
    "{price_including_tax",
    "{{price_excluding_tax}}",
    "x".repeat(257),
  ]) {
    expect(priceDisplaySuffixSchema.safeParse(suffix).success).toBe(false);
  }
});
