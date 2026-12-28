import { createServerFn } from "@tanstack/react-start";
import { useState } from "react";
import type { FormEvent } from "react";
import type { CatalogAttribute } from "tancommerce/catalog";
import { z } from "zod";
import type { CompatibleCatalogApi } from "./catalog-api.ts";

const loadOptions = createServerFn({ method: "GET" })
  .validator(z.strictObject({ productId: z.string().min(1).max(200) }))
  .handler(async ({ data }) => {
    const api: CompatibleCatalogApi = await import("tancommerce/catalog");
    return (await api.readCatalogVariationOptions?.(data.productId)) ?? [];
  });

export function SavedProductOptions({
  productId,
  disabled,
  onAdd,
  actionLabel = "Add selection to cart",
  selectedTerms = [],
}: {
  productId: string;
  disabled: boolean;
  onAdd: (terms: Array<string>) => Promise<void>;
  actionLabel?: string;
  selectedTerms?: Array<string>;
}) {
  const [options, setOptions] = useState<Array<CatalogAttribute> | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  async function open() {
    setLoading(true);
    setFailed(false);
    try {
      setOptions(await loadOptions({ data: { productId } }));
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const terms = new FormData(event.currentTarget).getAll("term");
    if (
      options &&
      terms.length === options.length &&
      terms.every((term): term is string => typeof term === "string" && term.length > 0)
    ) {
      await onAdd(terms);
    }
  }
  return (
    <div className="flex flex-col gap-2">
      {options === null ? (
        <button type="button" disabled={disabled || loading} onClick={() => void open()}>
          Choose options
        </button>
      ) : options.length ? (
        <form onSubmit={(event) => void submit(event)} className="flex flex-wrap gap-2">
          {options.map((attribute) => (
            <label key={attribute.id} className="flex flex-col gap-1">
              {attribute.name}
              <select
                name="term"
                required
                defaultValue={
                  attribute.terms.find((term) => selectedTerms.includes(term.id))?.id ?? ""
                }
                disabled={disabled}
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
          <button type="submit" disabled={disabled}>
            {actionLabel}
          </button>
        </form>
      ) : (
        <p role="status">No selectable options are available. Open the product page for details.</p>
      )}
      {failed && <p role="status">Options could not be loaded. Try again.</p>}
    </div>
  );
}
