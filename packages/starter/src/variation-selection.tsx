import type { CatalogAttribute } from "tancommerce/catalog";
import { createServerFn } from "@tanstack/react-start";
import { useEffect, useRef } from "react";
import { z } from "zod";
import type { CompatibleCatalogApi } from "./catalog-api.ts";
import { Button } from "./components/ui/button.tsx";
import { Field, FieldLabel } from "./components/ui/field.tsx";

const resolveVariationPreview = createServerFn({ method: "POST" })
  .validator(
    z.strictObject({
      productId: z.string().min(1).max(200),
      terms: z.array(z.string().min(1).max(200)).min(1).max(100),
    }),
  )
  .handler(async ({ data }) => {
    const api: CompatibleCatalogApi = await import("tancommerce/catalog");
    return (await api.resolveCatalogVariation?.(data.productId, data.terms))?.id ?? null;
  });

/** Submit choices to the server for exact, published variation resolution. */
export function VariationSelection({
  productId,
  attributes,
  defaultTerms = [],
  onResolved,
}: {
  productId: string;
  attributes: Array<CatalogAttribute>;
  defaultTerms?: Array<string>;
  onResolved?: (id: string | null) => void;
}) {
  const requestVersion = useRef(0);
  useEffect(
    () => () => {
      requestVersion.current++;
    },
    [],
  );
  return (
    <form
      method="post"
      action="/checkout/cart"
      className="flex flex-col items-start gap-4"
      onChange={(event) => {
        const version = ++requestVersion.current;
        onResolved?.(null);
        const terms = new FormData(event.currentTarget).getAll("attributeTermId");
        if (
          terms.length !== attributes.length ||
          !terms.every((term): term is string => typeof term === "string" && term.length > 0)
        ) {
          return;
        }
        void resolveVariationPreview({ data: { productId, terms } }).then(
          (id) => {
            if (version === requestVersion.current) {
              onResolved?.(id);
            }
          },
          () => {
            if (version === requestVersion.current) {
              onResolved?.(null);
            }
          },
        );
      }}
    >
      <input type="hidden" name="productId" value={productId} />
      {attributes.map((attribute) => (
        <Field key={attribute.id}>
          <FieldLabel htmlFor={`variation-${attribute.id}`}>{attribute.name}</FieldLabel>
          <select
            id={`variation-${attribute.id}`}
            name="attributeTermId"
            required
            defaultValue={attribute.terms.find(({ id }) => defaultTerms.includes(id))?.id ?? ""}
            className="rounded-md border border-input bg-background px-3 py-2 text-foreground"
          >
            <option value="">Choose {attribute.name}</option>
            {attribute.terms.map((term) => (
              <option key={term.id} value={term.id}>
                {term.name}
              </option>
            ))}
          </select>
        </Field>
      ))}
      <Button type="submit">Add selection to cart</Button>
    </form>
  );
}
