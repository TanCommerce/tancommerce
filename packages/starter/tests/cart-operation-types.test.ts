import type { RegisteredOpInput, RegisteredOpOutput } from "@tanstack/cms-core";
import { expectTypeOf, it } from "vite-plus/test";

it("keeps the mini-cart bound to the registered CMS cart operation types", () => {
  expectTypeOf<RegisteredOpInput<"tancommerceSetCartItem">>().toEqualTypeOf<{
    variantId: string;
    quantity: number;
    attributeTermIds?: Array<string> | undefined;
    configuration?: CommerceItemConfiguration | undefined;
  }>();
  expectTypeOf<RegisteredOpOutput<"tancommerceGetCart">>().toMatchTypeOf<{
    items: Array<{
      variantId: string;
      productId: string;
      quantity: number;
      unitAmount: number;
      currency: string;
    }>;
    currency: string | null;
  }>();
});
import type { CommerceItemConfiguration } from "tancommerce";
