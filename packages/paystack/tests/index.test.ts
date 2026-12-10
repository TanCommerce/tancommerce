import { expect, test } from "vite-plus/test";
import { paystackPaymentProvider } from "../src/index.ts";

test("paystack provider stub id", () => {
  expect(paystackPaymentProvider.id).toBe("paystack");
});
