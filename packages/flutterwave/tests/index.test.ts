import { expect, test } from "vite-plus/test";
import { flutterwavePaymentProvider } from "../src/index.ts";

test("flutterwave provider stub id", () => {
  expect(flutterwavePaymentProvider.id).toBe("flutterwave");
});
