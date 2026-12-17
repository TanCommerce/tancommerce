import { expect, it } from "vite-plus/test";
import { sameTaxDestination } from "../src/tax-location.ts";

it("matches normalized addresses while requiring every configured tax-location part", () => {
  expect(
    sameTaxDestination(
      { country: "us", region: "ca", postcode: "94103", city: "San Francisco" },
      { country: "US", region: "CA", postcode: "94103", city: " san francisco " },
    ),
  ).toBe(true);
  expect(
    sameTaxDestination(
      { country: "US", region: "CA", postcode: "94103" },
      { country: "US", region: "CA", postcode: "94104" },
    ),
  ).toBe(false);
  expect(sameTaxDestination(undefined, { country: "US" })).toBe(false);
});
