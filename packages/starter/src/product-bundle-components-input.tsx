import type { FieldInputProps, JsonValue } from "@tanstack/cms-core";
import { z } from "zod";
import { useState } from "react";

const componentsSchema = z.array(z.record(z.string(), z.json())).max(100);
const inputClass = "rounded-md border border-current/30 bg-transparent p-2";

function text(value: JsonValue | undefined) {
  return typeof value === "string" ? value : "";
}

function number(value: JsonValue | undefined) {
  return typeof value === "number" ? value : 0;
}

/** Native CMS field renderer for the bundle component list. */
export function ProductBundleComponentsInput({ value, onChange, disabled }: FieldInputProps) {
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
      const { variantIds: _variants, ...rest } = component;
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
              onChange={(event) => update(index, { productId: event.currentTarget.value })}
            />
          </label>
          <label className="grid gap-1">
            Allowed variant IDs
            <textarea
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
              onChange={(event) => update(index, { visible: event.currentTarget.checked })}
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
      <button type="button" disabled={disabled || components.length >= 100} onClick={add}>
        Add component
      </button>
    </div>
  );
}
