import { Button } from "../components/ui/button.tsx";
import { Input } from "../components/ui/input.tsx";
import { Field, FieldLabel } from "../components/ui/field.tsx";
import { ProductAddOnFields } from "../product-add-on-fields.tsx";
import type { ProductAddOnGroups } from "../product-add-ons.ts";
import { useState } from "react";

export function CartAction({
  variantId,
  productId,
  showQuantity = false,
  initialQuantity = 1,
  editing = false,
  addOnGroups = [],
}: {
  variantId: string;
  productId?: string;
  showQuantity?: boolean;
  initialQuantity?: number;
  editing?: boolean;
  addOnGroups?: ProductAddOnGroups;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <form
      method="post"
      encType="multipart/form-data"
      action="/checkout/cart"
      className="flex flex-wrap items-end gap-3"
      aria-label={editing ? `Update quantity for ${variantId}` : `Add ${variantId} to cart`}
      onSubmit={(event) => {
        if (editing || !document.querySelector("[data-cart-drawer]")) {
          return;
        }
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        form.set("variantId", variantId);
        setBusy(true);
        setError("");
        void fetch("/checkout/cart", {
          method: "POST",
          body: form,
          headers: { accept: "application/json" },
        })
          .then(async (response) => {
            if (!response.ok) {
              throw new Error("Could not add this item to your cart.");
            }
            const body: unknown = await response.json();
            if (
              typeof body === "object" &&
              body !== null &&
              "redirectAfterAdd" in body &&
              body.redirectAfterAdd === true
            ) {
              window.location.assign("/checkout");
              return;
            }
            window.dispatchEvent(new Event("tancommerce-cart-added"));
          })
          .catch(() => setError("Could not add this item to your cart. Please try again."))
          .finally(() => setBusy(false));
      }}
    >
      {productId && <input type="hidden" name="productId" value={productId} />}
      {!editing && <ProductAddOnFields groups={addOnGroups} />}
      {showQuantity && (
        <Field className="w-24">
          <FieldLabel htmlFor={`quantity-${variantId}`}>Quantity</FieldLabel>
          <Input
            id={`quantity-${variantId}`}
            name="quantity"
            type="number"
            min="1"
            step="1"
            defaultValue={String(initialQuantity)}
            required
          />
        </Field>
      )}
      <Button
        type="submit"
        name="variantId"
        value={variantId}
        disabled={busy}
        aria-label={editing ? `Update ${variantId} quantity` : `Add ${variantId} to cart`}
      >
        {editing ? "Update" : "Add to cart"}
      </Button>
      {error && (
        <p role="status" className="text-destructive">
          {error}
        </p>
      )}
    </form>
  );
}
