export function CartAction({ variantId }: { variantId: string }) {
  return (
    <form method="post" action="/checkout/cart">
      <button type="submit" name="variantId" value={variantId}>
        Add to cart
      </button>
    </form>
  );
}
