import { expect, it } from "vite-plus/test";
import { isConfirmedMarketplaceRefundStatus } from "../src/marketplace-refund-dispatch.ts";

it("maps only provider-specific final refund statuses to confirmed", () => {
  expect(isConfirmedMarketplaceRefundStatus("stripe", "succeeded")).toBe(true);
  expect(isConfirmedMarketplaceRefundStatus("stripe", "pending")).toBe(false);
  expect(isConfirmedMarketplaceRefundStatus("stripe", "processed")).toBe(false);

  expect(isConfirmedMarketplaceRefundStatus("paystack", "processed")).toBe(true);
  expect(isConfirmedMarketplaceRefundStatus("paystack", "processing")).toBe(false);
  expect(isConfirmedMarketplaceRefundStatus("paystack", "succeeded")).toBe(false);

  expect(isConfirmedMarketplaceRefundStatus("flutterwave", "succeeded")).toBe(true);
  expect(isConfirmedMarketplaceRefundStatus("flutterwave", "completed")).toBe(false);
  expect(isConfirmedMarketplaceRefundStatus("flutterwave", "pending")).toBe(false);
  expect(isConfirmedMarketplaceRefundStatus("flutterwave", undefined)).toBe(false);
});
