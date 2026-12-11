import { expect, it } from "vite-plus/test";
import { createPrivateCartCollection } from "../src/cart-collection.ts";

it("keeps shopper collections isolated and refreshes confirmed cart state", async () => {
  let quantity = 1;
  let unavailable = false;
  const first = createPrivateCartCollection(async () => {
    if (unavailable) {
      throw new Error("offline");
    }
    return {
      items: [{ variantId: "a", productId: "p", quantity, unitAmount: 200, currency: "USD" }],
      currency: "USD",
    };
  });
  const second = createPrivateCartCollection(async () => ({
    items: [{ variantId: "b", productId: "q", quantity: 3, unitAmount: 500, currency: "USD" }],
    currency: "USD",
  }));
  try {
    await Promise.all([first.preload(), second.preload()]);
    expect([...first.values()][0]?.cart.items[0]?.variantId).toBe("a");
    expect([...second.values()][0]?.cart.items[0]?.variantId).toBe("b");
    quantity = 2;
    await first.utils.refetch({ throwOnError: true });
    expect([...first.values()][0]?.cart.items[0]?.quantity).toBe(2);
    expect([...second.values()][0]?.cart.items[0]?.quantity).toBe(3);
    unavailable = true;
    await expect(first.utils.refetch({ throwOnError: true })).rejects.toThrow("offline");
    expect([...first.values()][0]?.cart.items[0]?.quantity).toBe(2);
  } finally {
    await Promise.all([first.cleanup(), second.cleanup()]);
  }
});
