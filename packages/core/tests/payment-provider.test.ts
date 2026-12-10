import { beforeEach, describe, expect, it } from "vite-plus/test";
import {
  clearPaymentProviders,
  getPaymentProvider,
  listPaymentProviders,
  mockPaymentProvider,
  registerPaymentProvider,
  requirePaymentProvider,
  stripePaymentProvider,
} from "../src/payment-provider/index.ts";

describe("payment-provider registry", () => {
  beforeEach(() => {
    clearPaymentProviders();
    registerPaymentProvider(stripePaymentProvider);
  });

  it("registers Stripe by default from the payment-provider entry", () => {
    expect(getPaymentProvider("stripe")?.label).toBe("Stripe");
  });

  it("registers additional providers", () => {
    registerPaymentProvider(mockPaymentProvider);
    expect(
      listPaymentProviders()
        .map((p) => p.id)
        .sort(),
    ).toEqual(["mock", "stripe"]);
  });

  it("requirePaymentProvider throws for missing ids", () => {
    expect(() => requirePaymentProvider("paystack")).toThrow(/not registered/);
  });

  it("mock provider declines tok_decline", async () => {
    registerPaymentProvider(mockPaymentProvider);
    const result = await mockPaymentProvider.charge?.({
      customerEmail: "a@b.co",
      amount: { currency: "USD", amount: 100 },
      paymentToken: "tok_decline",
    });
    expect(result?.status).toBe("declined");
  });
});
