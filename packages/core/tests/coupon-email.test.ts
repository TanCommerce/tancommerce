import { expect, it } from "vite-plus/test";
import {
  isValidCouponBillingEmailPattern,
  matchesCouponBillingEmail,
} from "../src/coupon-email.ts";

it("accepts exact addresses and valid asterisk email patterns", () => {
  expect(isValidCouponBillingEmailPattern("buyer@example.com")).toBe(true);
  expect(isValidCouponBillingEmailPattern("*@example.com")).toBe(true);
  expect(isValidCouponBillingEmailPattern("buyer+*@example.com")).toBe(true);
  expect(isValidCouponBillingEmailPattern("not-an-email")).toBe(false);
  expect(isValidCouponBillingEmailPattern("")).toBe(false);
});

it("matches billing emails case-insensitively with only asterisk wildcards", () => {
  expect(matchesCouponBillingEmail("Buyer@Example.com", ["buyer@example.com"])).toBe(true);
  expect(matchesCouponBillingEmail("buyer+summer@example.com", ["buyer+*@example.com"])).toBe(true);
  expect(matchesCouponBillingEmail("buyer@example.org", ["*@example.com"])).toBe(false);
  expect(matchesCouponBillingEmail("buyerXbar@example.com", ["buyer+bar@example.com"])).toBe(false);
});

it("fails closed when a restricted coupon has no valid billing email", () => {
  expect(matchesCouponBillingEmail(undefined, ["buyer@example.com"])).toBe(false);
  expect(matchesCouponBillingEmail("not-an-email", ["buyer@example.com"])).toBe(false);
  expect(matchesCouponBillingEmail(undefined, [])).toBe(true);
});
