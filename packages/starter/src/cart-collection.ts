import type { RegisteredOpOutput } from "@tanstack/cms-core";
import { QueryClient } from "@tanstack/query-core";
import { queryCollectionOptions } from "@tanstack/query-db-collection";
import { createCollection } from "@tanstack/react-db";
import { z } from "zod";

export type Cart = RegisteredOpOutput<"tancommerceGetCart">;
export const cartSchema: z.ZodType<Cart> = z.object({
  items: z.array(
    z.object({
      variantId: z.string(),
      productId: z.string(),
      attributeTermIds: z.array(z.string()).optional(),
      quantity: z.int().positive(),
      unitAmount: z.int().nonnegative(),
      lineAdjustment: z.int().safe().optional(),
      configuration: z.record(z.string(), z.json()).optional(),
      pricingVersions: z.array(z.tuple([z.string(), z.string()])).optional(),
      currency: z.string(),
      backorderNotice: z.literal(true).optional(),
    }),
  ),
  currency: z.string().nullable(),
});

export async function readPrivateCart(): Promise<Cart> {
  const response = await fetch("/api/cms/v1/ops/tancommerceGetCart?input=%7B%7D", {
    cache: "no-store",
  });
  if (response.status === 401) {
    return { items: [], currency: null };
  }
  if (!response.ok) {
    throw new Error("Your cart could not be loaded.");
  }
  const body: unknown = await response.json();
  return z.object({ result: cartSchema }).parse(body).result;
}

export function createPrivateCartCollection(readCart: () => Promise<Cart> = readPrivateCart) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return createCollection(
    queryCollectionOptions({
      queryKey: ["private-cart"],
      queryClient,
      queryFn: async () => [{ id: "current", cart: await readCart() }],
      getKey: (row) => row.id,
    }),
  );
}
