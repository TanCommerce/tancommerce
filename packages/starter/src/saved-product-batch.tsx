import { createServerFn } from "@tanstack/react-start";
import { useState } from "react";
import type { FormEvent } from "react";
import type { CatalogAttribute } from "tancommerce/catalog";
import { z } from "zod";

type BatchOption = {
  productId: string;
  options: Array<CatalogAttribute> | null;
  available: boolean;
};
export type SavedBatchSelection = { productId: string; attributeTermIds?: Array<string> };

const loadBatchOptions = createServerFn({ method: "GET" })
  .validator(z.strictObject({ productIds: z.array(z.string().min(1).max(200)).max(100) }))
  .handler(async ({ data }) => {
    const { readCatalogProduct, readCatalogVariationOptions } = await import("tancommerce/catalog");
    const result: Array<BatchOption> = [];
    for (let offset = 0; offset < data.productIds.length; offset += 8) {
      const batch = await Promise.all(
        data.productIds.slice(offset, offset + 8).map(async (productId) => {
          const product = await readCatalogProduct(productId);
          if (product?.productType === "simple" && product.variants.length === 1) {
            return { productId, options: null, available: true };
          }
          if (product?.productType === "variable") {
            const options = await readCatalogVariationOptions(productId);
            return { productId, options, available: options.length > 0 };
          }
          return { productId, options: null, available: false };
        }),
      );
      result.push(...batch);
    }
    return result;
  });

export function SavedProductBatch({
  productIds,
  savedSelections = [],
  disabled,
  onAdd,
}: {
  productIds: Array<string>;
  savedSelections?: Array<{ productId: string; attributeTermIds: Array<string> }>;
  disabled: boolean;
  onAdd: (selections: Array<SavedBatchSelection>) => Promise<void>;
}) {
  const [options, setOptions] = useState<Array<BatchOption> | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [selectionError, setSelectionError] = useState(false);

  async function open() {
    setLoading(true);
    setFailed(false);
    try {
      setOptions(await loadBatchOptions({ data: { productIds } }));
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }

  function toggle(productId: string) {
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(productId)) {
        next.delete(productId);
      } else {
        next.add(productId);
      }
      return next;
    });
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!options) {
      return;
    }
    setSelectionError(false);
    const data = new FormData(event.currentTarget);
    const selections: Array<SavedBatchSelection> = [];
    for (const [index, option] of options.entries()) {
      if (!selected.has(option.productId) || !option.available) {
        continue;
      }
      const terms = (option.options ?? []).map((_, termIndex) =>
        data.get(`term-${index}-${termIndex}`),
      );
      if (!terms.every((term): term is string => typeof term === "string" && term.length > 0)) {
        return;
      }
      const saved = savedSelections.filter(({ productId }) => productId === option.productId);
      if (
        saved.length &&
        !saved.some(
          (entry) =>
            JSON.stringify([...entry.attributeTermIds].sort()) ===
            JSON.stringify([...terms].sort()),
        )
      ) {
        setSelectionError(true);
        return;
      }
      selections.push({
        productId: option.productId,
        ...(option.options ? { attributeTermIds: terms } : null),
      });
    }
    if (selections.length) {
      await onAdd(selections);
    }
  }

  if (productIds.length > 100) {
    return <p>Choose products individually for lists over 100 items.</p>;
  }
  return (
    <div className="flex flex-col gap-2">
      {options === null ? (
        <button type="button" disabled={disabled || loading} onClick={() => void open()}>
          Choose products for cart
        </button>
      ) : (
        <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-3">
          <fieldset disabled={disabled} className="flex flex-col gap-2">
            <legend>Products to move</legend>
            {options.map((option, index) => (
              <div key={option.productId}>
                <label>
                  <input
                    type="checkbox"
                    checked={selected.has(option.productId)}
                    disabled={!option.available}
                    onChange={() => toggle(option.productId)}
                  />
                  {option.productId}
                  {!option.available && " (unavailable)"}
                </label>
                {selected.has(option.productId) &&
                  option.options?.map((attribute, termIndex) => (
                    <label key={attribute.id} className="flex flex-col gap-1">
                      {attribute.name}
                      <select
                        name={`term-${index}-${termIndex}`}
                        required
                        defaultValue={(() => {
                          const saved = savedSelections.filter(
                            ({ productId }) => productId === option.productId,
                          );
                          return saved.length === 1
                            ? (attribute.terms.find(({ id }) =>
                                saved[0].attributeTermIds.includes(id),
                              )?.id ?? "")
                            : "";
                        })()}
                        className="rounded-md border border-input bg-background px-2 py-1 text-foreground"
                      >
                        <option value="">Choose {attribute.name}</option>
                        {attribute.terms.map((term) => (
                          <option key={term.id} value={term.id}>
                            {term.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  ))}
              </div>
            ))}
          </fieldset>
          <button type="submit" disabled={disabled || selected.size === 0}>
            Move selected products to cart
          </button>
          <button
            type="button"
            disabled={disabled}
            onClick={() => {
              setOptions(null);
              setSelected(new Set());
            }}
          >
            Close selection
          </button>
        </form>
      )}
      {failed && <p role="status">Product options could not be loaded. Try again.</p>}
      {selectionError && (
        <p role="status">Choose a saved variation before moving it to the cart.</p>
      )}
    </div>
  );
}
