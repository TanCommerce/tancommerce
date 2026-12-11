import type { ReactNode } from "react";
import { Button } from "../components/ui/button.tsx";

export function CartLink({ children }: { children: ReactNode }) {
  return (
    <a className="shop-cart-link" href="/checkout">
      {children}
    </a>
  );
}

export function CartAction({ variantId }: { variantId: string }) {
  return (
    <form method="post" action="/checkout/cart">
      <Button
        type="submit"
        name="variantId"
        value={variantId}
        aria-label={`Add ${variantId} to cart`}
      >
        Add to cart
      </Button>
    </form>
  );
}
