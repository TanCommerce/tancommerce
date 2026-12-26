import type { CatalogAttribute } from "tancommerce/catalog";
import { Button } from "./components/ui/button.tsx";
import { Field, FieldLabel } from "./components/ui/field.tsx";

/** Submit choices to the server for exact, published variation resolution. */
export function VariationSelection({
  productId,
  attributes,
}: {
  productId: string;
  attributes: Array<CatalogAttribute>;
}) {
  return (
    <form method="post" action="/checkout/cart" className="flex flex-col items-start gap-4">
      <input type="hidden" name="productId" value={productId} />
      {attributes.map((attribute) => (
        <Field key={attribute.id}>
          <FieldLabel htmlFor={`variation-${attribute.id}`}>{attribute.name}</FieldLabel>
          <select
            id={`variation-${attribute.id}`}
            name="attributeTermId"
            required
            defaultValue=""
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
