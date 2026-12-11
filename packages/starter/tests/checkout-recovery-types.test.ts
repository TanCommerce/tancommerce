import type { RegisteredOpInput, RegisteredOpOutput } from "@tanstack/cms-core";
import { expectTypeOf, it } from "vite-plus/test";
import "../src/cms.definition.ts";

it("registers typed staff recovery operations", () => {
  expectTypeOf<RegisteredOpInput<"tancommerceListCheckoutRecovery">>().toEqualTypeOf<{
    kind: "payment" | "fulfillment";
    cursor?: string;
  }>();
  expectTypeOf<RegisteredOpInput<"tancommerceRetryPaymentConfirmation">>().toEqualTypeOf<{
    confirmationId: string;
  }>();
  expectTypeOf<RegisteredOpInput<"tancommerceRetryFulfillment">>().toEqualTypeOf<{
    orderId: string;
  }>();
  expectTypeOf<RegisteredOpOutput<"tancommerceRetryFulfillment">>().toEqualTypeOf<{
    orderId: string;
    fulfillmentStatus: "ready" | "exception";
  }>();
});
