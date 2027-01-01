import type { FieldInputProps, JsonValue } from "@tanstack/cms-core";
import { z } from "zod";
import { useState } from "react";
import { WooBundleImport } from "./woo-bundle-import.tsx";

const componentsSchema = z.array(z.record(z.string(), z.json())).max(100);
const inputClass = "rounded-md border border-current/30 bg-transparent p-2";

function text(value: JsonValue | undefined) {
  return typeof value === "string" ? value : "";
}

function number(value: JsonValue | undefined) {
  return typeof value === "number" ? value : 0;
}

export type BundleCatalogOptions = {
  search: (query: string) => Promise<Array<{ id: string; title: string }>>;
  variants: (
    productId: string,
    query?: string,
  ) => Promise<Array<{ id: string; sku: string; title?: string }>>;
};

function BundleCatalogPicker({
  catalog,
  productId,
  allowed,
  selectProduct,
  selectVariants,
}: {
  catalog: BundleCatalogOptions;
  productId: string;
  allowed: Array<string>;
  selectProduct: (id: string) => void;
  selectVariants: (ids: Array<string>) => void;
}) {
  const [query, setQuery] = useState("");
  const [products, setProducts] = useState<Array<{ id: string; title: string }>>([]);
  const [variants, setVariants] = useState<Array<{ id: string; sku: string; title?: string }>>([]);
  const [variantQuery, setVariantQuery] = useState("");
  const [variantsLoaded, setVariantsLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function search() {
    setBusy(true);
    setMessage("");
    try {
      const results = await catalog.search(query.trim());
      setProducts(results);
      setMessage(results.length ? "Select a product." : "No matching products.");
    } catch {
      setMessage("Product search is unavailable.");
    } finally {
      setBusy(false);
    }
  }
  async function loadVariants(query?: string) {
    setBusy(true);
    setMessage("");
    try {
      const results = await catalog.variants(productId, query);
      setVariants(results);
      setVariantsLoaded(true);
      setMessage(results.length ? "Select allowed variants." : "No matching public variants.");
    } catch {
      setMessage("Variants are unavailable.");
    } finally {
      setBusy(false);
    }
  }
  const normalizedVariantQuery = variantQuery.trim().toLocaleLowerCase();
  const matchingVariants = variants.filter(
    ({ id, sku, title }) =>
      !normalizedVariantQuery ||
      id.toLocaleLowerCase().includes(normalizedVariantQuery) ||
      sku.toLocaleLowerCase().includes(normalizedVariantQuery) ||
      title?.toLocaleLowerCase().includes(normalizedVariantQuery) === true,
  );
  return (
    <div className="grid gap-2">
      <label className="grid gap-1">
        Search catalog products
        <input
          className={inputClass}
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
        />
      </label>
      <button type="button" disabled={busy} onClick={() => void search()}>
        Search products
      </button>
      {products.map((product) => (
        <button
          key={product.id}
          type="button"
          disabled={busy}
          onClick={() => selectProduct(product.id)}
        >
          {product.title} ({product.id})
        </button>
      ))}
      {productId ? (
        <button type="button" disabled={busy} onClick={() => void loadVariants()}>
          Load variants
        </button>
      ) : null}
      {productId ? (
        <>
          <label className="grid gap-1">
            Search variants by title, SKU, or option value
            <input
              className={inputClass}
              value={variantQuery}
              onChange={(event) => setVariantQuery(event.currentTarget.value)}
            />
          </label>
          <button
            type="button"
            disabled={busy || !variantQuery.trim()}
            onClick={() => void loadVariants(variantQuery.trim())}
          >
            Search matching variants
          </button>
        </>
      ) : null}
      {matchingVariants.map((variant) => (
        <label key={variant.id}>
          <input
            type="checkbox"
            checked={allowed.includes(variant.id)}
            onChange={(event) =>
              selectVariants(
                event.currentTarget.checked
                  ? [...allowed, variant.id]
                  : allowed.filter((id) => id !== variant.id),
              )
            }
          />
          {variant.title || variant.sku || variant.id} ({variant.sku || variant.id})
        </label>
      ))}
      {variantsLoaded && matchingVariants.length === 0 ? (
        <p role="status">No matching variants. Try another search or load variants again.</p>
      ) : null}
      {message ? <p role="status">{message}</p> : null}
    </div>
  );
}

/** Native CMS field renderer for the bundle component list. */
export function ProductBundleComponentsInput({
  value,
  onChange,
  disabled,
  catalog,
}: FieldInputProps & { catalog?: BundleCatalogOptions }) {
  const [revision, setRevision] = useState(0);
  const parsed = componentsSchema.safeParse(value ?? []);
  if (!parsed.success) {
    return (
      <div className="grid gap-2">
        <p role="alert">The component list is invalid.</p>
        <button type="button" disabled={disabled} onClick={() => onChange([])}>
          Replace with an empty list
        </button>
      </div>
    );
  }
  const components = parsed.data;
  function update(index: number, changes: Record<string, JsonValue>) {
    onChange(
      components.map((component, i) => (i === index ? { ...component, ...changes } : component)),
    );
  }
  function changeProduct(index: number, productId: string) {
    onChange(
      components.map((component, i) => {
        if (i !== index || component.productId === productId) {
          return component;
        }
        const { variantIds: _variants, fixedAttributeTermIds: _terms, ...rest } = component;
        return { ...rest, productId };
      }),
    );
  }
  function variants(index: number, raw: string) {
    const ids = [
      ...new Set(
        raw
          .split(/[\n,]/)
          .map((id) => id.trim())
          .filter(Boolean),
      ),
    ];
    const next = components.map((component, i) => {
      if (i !== index) {
        return component;
      }
      const { variantIds: _variants, fixedAttributeTermIds: _terms, ...rest } = component;
      return ids.length ? { ...rest, variantIds: ids } : rest;
    });
    onChange(next);
  }
  function add() {
    const keys = new Set(components.map((component) => text(component.key)));
    let index = 1;
    while (keys.has(`component-${index}`)) {
      index++;
    }
    onChange([
      ...components,
      {
        key: `component-${index}`,
        productId: "",
        min: 1,
        max: 1,
        defaultQuantity: 1,
        pricedIndividually: false,
        discountBps: 0,
        visible: true,
      },
    ]);
  }
  return (
    <div className="grid gap-3">
      {components.map((component, index) => (
        <fieldset
          key={`${revision}-${index}`}
          disabled={disabled}
          className="grid gap-3 rounded-md border border-current/30 p-3"
        >
          <legend>Component {index + 1}</legend>
          <label className="grid gap-1">
            Component key
            <input
              className={inputClass}
              value={text(component.key)}
              onChange={(event) => update(index, { key: event.currentTarget.value })}
            />
          </label>
          <label className="grid gap-1">
            Product ID
            <input
              className={inputClass}
              value={text(component.productId)}
              onChange={(event) => changeProduct(index, event.currentTarget.value)}
            />
          </label>
          {catalog ? (
            <BundleCatalogPicker
              key={text(component.productId)}
              catalog={catalog}
              productId={text(component.productId)}
              allowed={
                Array.isArray(component.variantIds)
                  ? component.variantIds.filter((id) => typeof id === "string")
                  : []
              }
              selectProduct={(id) => changeProduct(index, id)}
              selectVariants={(ids) => variants(index, ids.join(","))}
            />
          ) : null}
          <label className="grid gap-1">
            Allowed variant IDs
            <textarea
              key={JSON.stringify(component.variantIds ?? [])}
              className={inputClass}
              defaultValue={
                Array.isArray(component.variantIds)
                  ? component.variantIds.filter((id) => typeof id === "string").join(", ")
                  : ""
              }
              onBlur={(event) => variants(index, event.currentTarget.value)}
            />
          </label>
          <p>Leave variant IDs empty to allow any eligible variation.</p>
          <label>
            <input
              type="checkbox"
              checked={component.shippedIndividually === true}
              onChange={(event) =>
                update(index, { shippedIndividually: event.currentTarget.checked })
              }
            />
            Ship individually in assembled bundles
          </label>
          {component.visible === false ? (
            <label className="grid gap-1">
              Fixed attribute term IDs
              <textarea
                key={JSON.stringify(component.fixedAttributeTermIds ?? [])}
                className={inputClass}
                defaultValue={
                  Array.isArray(component.fixedAttributeTermIds)
                    ? component.fixedAttributeTermIds
                        .filter((id) => typeof id === "string")
                        .join(", ")
                    : ""
                }
                onBlur={(event) => {
                  const ids = [
                    ...new Set(
                      event.currentTarget.value
                        .split(/[\n,]/)
                        .map((id) => id.trim())
                        .filter(Boolean),
                    ),
                  ];
                  if (ids.length) {
                    update(index, { fixedAttributeTermIds: ids });
                  } else {
                    onChange(
                      components.map((entry, i) => {
                        if (i !== index) {
                          return entry;
                        }
                        const { fixedAttributeTermIds: _terms, ...rest } = entry;
                        return rest;
                      }),
                    );
                  }
                }}
              />
              <span>
                For a hidden wildcard variation, enter its published term IDs and one allowed
                variant.
              </span>
            </label>
          ) : null}

          {(["min", "max", "defaultQuantity", "discountBps"] as const).map((field) => (
            <label key={field} className="grid gap-1">
              {
                {
                  min: "Minimum quantity",
                  max: "Maximum quantity",
                  defaultQuantity: "Default quantity",
                  discountBps: "Discount in basis points",
                }[field]
              }
              <input
                type="number"
                min={0}
                step={1}
                className={inputClass}
                value={number(component[field])}
                onChange={(event) => update(index, { [field]: Number(event.currentTarget.value) })}
              />
            </label>
          ))}
          <label>
            <input
              type="checkbox"
              checked={component.pricedIndividually === true}
              onChange={(event) =>
                update(index, { pricedIndividually: event.currentTarget.checked })
              }
            />
            Price individually
          </label>
          <label>
            <input
              type="checkbox"
              checked={component.visible !== false}
              onChange={(event) => {
                const visible = event.currentTarget.checked;
                if (visible) {
                  onChange(
                    components.map((entry, i) => {
                      if (i !== index) {
                        return entry;
                      }
                      const { fixedAttributeTermIds: _terms, ...rest } = entry;
                      return { ...rest, visible };
                    }),
                  );
                } else {
                  update(index, { visible });
                }
              }}
            />
            Show to shoppers
          </label>
          <button
            type="button"
            onClick={() => {
              setRevision((current) => current + 1);
              onChange(components.filter((_, i) => i !== index));
            }}
          >
            Remove component
          </button>
        </fieldset>
      ))}
      <WooBundleImport disabled={disabled} replace={onChange} />
      <button type="button" disabled={disabled || components.length >= 100} onClick={add}>
        Add component
      </button>
    </div>
  );
}
