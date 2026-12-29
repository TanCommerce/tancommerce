import type { StorefrontBundle } from "./bundle-storefront.ts";
import { Button } from "./components/ui/button.tsx";
import { Field, FieldLabel } from "./components/ui/field.tsx";
import { Input } from "./components/ui/input.tsx";

export function ProductBundleAction({ bundle }: { bundle: StorefrontBundle }) {
  return (
    <form method="post" action="/checkout/cart" className="flex flex-col gap-4">
      <input type="hidden" name="bundleMode" value="add" />
      <input type="hidden" name="bundleProductId" value={bundle.productId} />
      {bundle.components.map((component) => (
        <fieldset
          key={component.key}
          className="flex flex-col gap-2 rounded-md border border-border p-3"
        >
          <legend>{component.title}</legend>
          {component.variable ? (
            <>
              <input
                type="hidden"
                name={"bundleVariableProduct:" + component.key}
                value={component.variable.productId}
              />
              {component.variable.attributes.map((attribute) => (
                <Field key={attribute.id}>
                  <FieldLabel htmlFor={`bundle-${component.key}-${attribute.id}`}>
                    {attribute.name}
                  </FieldLabel>
                  <select
                    id={`bundle-${component.key}-${attribute.id}`}
                    name={"bundleTerm:" + component.key}
                    required
                    defaultValue=""
                    className="rounded-md border border-input bg-background p-2 text-foreground"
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
            </>
          ) : (
            <Field>
              <FieldLabel htmlFor={"bundle-variant-" + component.key}>Variant</FieldLabel>
              <select
                id={"bundle-variant-" + component.key}
                name={"bundleVariant:" + component.key}
                className="rounded-md border border-input bg-background p-2 text-foreground"
              >
                {component.variants.map((variant) => (
                  <option key={variant.id} value={variant.id}>
                    {variant.sku}
                  </option>
                ))}
              </select>
            </Field>
          )}
          <Field>
            <FieldLabel htmlFor={"bundle-quantity-" + component.key}>Quantity</FieldLabel>
            <Input
              id={"bundle-quantity-" + component.key}
              name={"bundleQuantity:" + component.key}
              type="number"
              min={component.min}
              max={component.max}
              step="1"
              defaultValue={String(component.defaultQuantity)}
              required
            />
          </Field>
        </fieldset>
      ))}
      <Field>
        <FieldLabel htmlFor="bundle-count">Bundle quantity</FieldLabel>
        <Input
          id="bundle-count"
          name="quantity"
          type="number"
          min="1"
          max="1000"
          step="1"
          defaultValue="1"
          required
        />
      </Field>
      <Button type="submit">Add bundle to cart</Button>
    </form>
  );
}
