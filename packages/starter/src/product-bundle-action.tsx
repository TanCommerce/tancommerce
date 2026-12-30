import type { EditableBundleSelection, StorefrontBundle } from "./bundle-storefront.ts";
import { Button } from "./components/ui/button.tsx";
import { Field, FieldLabel } from "./components/ui/field.tsx";
import { Input } from "./components/ui/input.tsx";

type Component = StorefrontBundle["components"][number];

type Selection = EditableBundleSelection["selection"][number];

function BundleVariantFields({
  component,
  selected,
}: {
  component: Component;
  selected?: Selection;
}) {
  return component.variable ? (
    <>
      <input
        type="hidden"
        name={"bundleVariableProduct:" + component.key}
        value={component.variable.productId}
      />
      {component.variable.attributes.map((attribute) => (
        <Field key={attribute.id}>
          <FieldLabel htmlFor={`bundle-${component.key}-${attribute.id}`}>
            {component.title} — {attribute.name}
          </FieldLabel>
          <select
            id={`bundle-${component.key}-${attribute.id}`}
            name={"bundleTerm:" + component.key}
            required
            defaultValue={
              attribute.terms.find((term) => selected?.attributeTermIds?.includes(term.id))?.id ??
              ""
            }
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
      <FieldLabel htmlFor={"bundle-variant-" + component.key}>{component.title} variant</FieldLabel>
      <select
        id={"bundle-variant-" + component.key}
        name={"bundleVariant:" + component.key}
        defaultValue={selected?.variantId}
        className="rounded-md border border-input bg-background p-2 text-foreground"
      >
        {component.variants.map((variant) => (
          <option key={variant.id} value={variant.id}>
            {variant.sku}
          </option>
        ))}
      </select>
    </Field>
  );
}

function BundleQuantityField({
  component,
  selected,
  editing,
}: {
  component: Component;
  selected?: Selection;
  editing: boolean;
}) {
  return (
    <Field>
      <FieldLabel htmlFor={"bundle-quantity-" + component.key}>
        {component.title} quantity
      </FieldLabel>
      <Input
        id={"bundle-quantity-" + component.key}
        name={"bundleQuantity:" + component.key}
        type="number"
        min={component.min}
        max={component.max}
        step="1"
        defaultValue={String(selected?.quantity ?? (editing ? 0 : component.defaultQuantity))}
        required
      />
    </Field>
  );
}

export function ProductBundleAction({
  bundle,
  edit,
}: {
  bundle: StorefrontBundle;
  edit?: EditableBundleSelection;
}) {
  const selection = new Map(edit?.selection.map((entry) => [entry.key, entry]));
  return (
    <form method="post" action="/checkout/cart" className="flex flex-col gap-4">
      <input type="hidden" name="bundleMode" value={edit ? "edit" : "add"} />
      {edit && <input type="hidden" name="variantId" value={edit.variantId} />}
      <input type="hidden" name="bundleProductId" value={bundle.productId} />
      {bundle.layout === "tabular" ? (
        <div className="overflow-x-auto">
          <table className="w-full text-left">
            <thead>
              <tr>
                <th scope="col">Product</th>
                <th scope="col">Options</th>
                <th scope="col">Quantity</th>
              </tr>
            </thead>
            <tbody>
              {bundle.components.map((component) => (
                <tr key={component.key} className="border-t border-border">
                  <th scope="row" className="p-2">
                    {component.title}
                  </th>
                  <td className="p-2">
                    <BundleVariantFields
                      component={component}
                      selected={selection.get(component.key)}
                    />
                  </td>
                  <td className="p-2">
                    <BundleQuantityField
                      component={component}
                      selected={selection.get(component.key)}
                      editing={Boolean(edit)}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div
          className={bundle.layout === "grid" ? "grid gap-4 sm:grid-cols-2" : "flex flex-col gap-4"}
        >
          {bundle.components.map((component) => (
            <fieldset
              key={component.key}
              className="flex flex-col gap-2 rounded-md border border-border p-3"
            >
              <legend>{component.title}</legend>
              <BundleVariantFields component={component} selected={selection.get(component.key)} />
              <BundleQuantityField
                component={component}
                selected={selection.get(component.key)}
                editing={Boolean(edit)}
              />
            </fieldset>
          ))}
        </div>
      )}
      <Field>
        <FieldLabel htmlFor="bundle-count">Bundle quantity</FieldLabel>
        <Input
          id="bundle-count"
          name="quantity"
          type="number"
          min="1"
          max="1000"
          step="1"
          defaultValue={String(edit?.quantity ?? 1)}
          required
        />
      </Field>
      <Button type="submit">{edit ? "Update bundle in cart" : "Add bundle to cart"}</Button>
    </form>
  );
}
