import { expect, it } from "vite-plus/test";
import { paystackPaymentProvider } from "../src/index.ts";

it("does not advertise unfinished Paystack operations", () => {
  expect(paystackPaymentProvider.capabilities).toMatchObject({
    hostedCheckout: false,
    onPageCheckout: false,
    refunds: false,
    subscriptions: false,
    connect: false,
    splits: false,
  });
});
