import { Button } from "../components/ui/button.tsx";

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
