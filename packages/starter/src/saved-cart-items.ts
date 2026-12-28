import { useEffect, useState } from "react";
import { z } from "zod";

const savedItemsSchema = z.array(
  z.object({
    variantId: z.string(),
    productId: z.string(),
    quantity: z.int().positive(),
    attributeTermIds: z.array(z.string()).optional(),
  }),
);
type SavedItems = z.infer<typeof savedItemsSchema>;

async function readSavedItems() {
  const response = await fetch("/api/cms/v1/ops/tancommerceGetSavedCartItems?input=%7B%7D", {
    cache: "no-store",
  });
  if (!response.ok) {
    return null;
  }
  const data: unknown = await response.json();
  return z.object({ result: savedItemsSchema }).parse(data).result;
}

/** Account-only controls are shown only when the host enables the operations. */
export function useSavedCartItems(
  open: boolean,
  cartSignature: string,
  refreshCart: () => Promise<void>,
) {
  const [items, setItems] = useState<SavedItems | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  useEffect(() => {
    let active = true;
    if (open) {
      void readSavedItems().then(
        (result) => {
          if (active) {
            setItems(result);
          }
        },
        () => {
          if (active) {
            setItems(null);
          }
        },
      );
    }
    return () => {
      active = false;
    };
  }, [open, cartSignature]);

  async function change(action: "save" | "restore" | "remove", variantId: string) {
    const operation =
      action === "save"
        ? "tancommerceSaveCartItemForLater"
        : action === "restore"
          ? "tancommerceRestoreSavedCartItem"
          : "tancommerceRemoveSavedCartItem";
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/cms/v1/ops/" + operation, {
        method: "POST",
        headers: { "content-type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({ variantId }),
      });
      if (!response.ok) {
        throw new Error("Saved item unavailable.");
      }
      setMessage(
        action === "save"
          ? "Item saved for later."
          : action === "restore"
            ? "Item moved to cart."
            : "Saved item removed.",
      );
      try {
        const refreshed = await readSavedItems();
        setItems(refreshed);
        await refreshCart();
        if (refreshed === null) {
          setMessage("The item was updated. Refresh the cart to see the latest items.");
        }
      } catch {
        setMessage("The item was updated. Refresh the cart to see the latest items.");
      }
    } catch {
      setMessage("The item could not be updated. Refresh the cart and try again.");
    } finally {
      setBusy(false);
    }
  }
  function reset() {
    setItems(null);
    setMessage("");
  }
  return { items, busy, message, change, reset };
}
