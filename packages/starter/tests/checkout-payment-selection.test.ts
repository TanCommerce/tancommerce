import { expect, it } from "vite-plus/test";
import { checkoutPaymentSelection } from "../src/checkout-payment-selection.ts";

it("requires a choice even for one available method when the merchant requests it", () => {
  const choices = [{ id: "provider:stripe", kind: "provider" as const }];
  expect(checkoutPaymentSelection(choices, true)).toEqual({ autoStart: false, selectedId: "" });
  expect(checkoutPaymentSelection(choices, false)).toEqual({
    autoStart: true,
    selectedId: "provider:stripe",
  });
});

it("keeps offline choices explicit and handles empty choices", () => {
  expect(checkoutPaymentSelection([{ id: "offline:cod", kind: "offline" }], false)).toEqual({
    autoStart: false,
    selectedId: "offline:cod",
  });
  expect(checkoutPaymentSelection([], true)).toEqual({ autoStart: false, selectedId: "" });
});
