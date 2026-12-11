import { Badge } from "./components/ui/badge.tsx";

export function DemoBanner() {
  if (import.meta.env.VITE_TANCOMMERCE_DEMO !== "true") {
    return null;
  }

  return (
    <aside className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border bg-muted px-4 py-2 text-sm text-foreground">
      <Badge variant="secondary">Demo store</Badge>
      <span>
        Browse the collection, add items to your cart, and explore checkout. Use test card 4242 4242
        4242 4242 with any future expiry and security code. No real charges or orders.
      </span>
    </aside>
  );
}
