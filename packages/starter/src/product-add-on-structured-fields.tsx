import type { JsonValue } from "@tanstack/cms-core";
import { useState } from "react";
import { z } from "zod";

type JsonObject = { [key: string]: JsonValue };
type FieldType =
  | "choice"
  | "checkbox"
  | "text"
  | "date"
  | "quantity"
  | "customer-price"
  | "file"
  | "heading";
const fieldTypes: Array<FieldType> = [
  "choice",
  "checkbox",
  "text",
  "date",
  "quantity",
  "customer-price",
  "file",
  "heading",
];
const controlClass = "rounded-md border border-current/30 bg-transparent px-2 py-1";

function object(value: JsonValue | undefined): value is JsonObject {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function property(record: JsonObject, key: string, value: JsonValue | undefined): JsonObject {
  const next = { ...record };
  if (value === undefined) {
    delete next[key];
  } else {
    next[key] = value;
  }
  return next;
}

function uniqueKey(items: Array<JsonValue>, prefix: string) {
  const keys = new Set(
    items.flatMap((item) => (object(item) && typeof item.key === "string" ? [item.key] : [])),
  );
  let index = 1;
  while (keys.has(prefix + index)) {
    index++;
  }
  return prefix + index;
}

function newField(type: FieldType, key: string): JsonObject {
  const base = { key, label: "New " + type, type };
  switch (type) {
    case "choice":
    case "checkbox":
      return { ...base, options: [{ key: "option1", label: "Option 1" }] };
    case "quantity":
      return { ...base, min: 1, max: 10 };
    case "file":
      return { ...base, maxBytes: 1024 * 1024, mimeTypes: ["image/png"] };
    case "customer-price":
      return { ...base, currency: "", minAmount: 0, maxAmount: 0 };
    default:
      return base;
  }
}

function TextSetting({
  label,
  value,
  onChange,
}: {
  label: string;
  value: JsonValue | undefined;
  onChange: (value: string) => void;
}) {
  return (
    <label className="grid gap-1 text-sm">
      {label}
      <input
        className={controlClass}
        value={typeof value === "string" ? value : ""}
        onChange={(event) => onChange(event.currentTarget.value)}
      />
    </label>
  );
}

function NumberSetting({
  label,
  value,
  onChange,
}: {
  label: string;
  value: JsonValue | undefined;
  onChange: (value: number | null) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const display = draft ?? (typeof value === "number" ? String(value) : "");
  return (
    <label className="grid gap-1 text-sm">
      {label}
      <input
        type="text"
        inputMode="numeric"
        className={controlClass}
        value={display}
        onFocus={() => setDraft(display)}
        onBlur={() => setDraft(null)}
        onChange={(event) => {
          const text = event.currentTarget.value;
          if (/^-?\d*$/.test(text)) {
            setDraft(text);
            const next = Number(text);
            onChange(text !== "" && text !== "-" && Number.isSafeInteger(next) ? next : null);
          }
        }}
      />
    </label>
  );
}

function SelectSetting({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: JsonValue | undefined;
  options: Array<string>;
  onChange: (value: string) => void;
}) {
  return (
    <label className="grid gap-1 text-sm">
      {label}
      <select
        className={controlClass}
        value={typeof value === "string" ? value : options[0]}
        onChange={(event) => onChange(event.currentTarget.value)}
      >
        {options.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
    </label>
  );
}

function ToggleSetting({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <label className="flex items-center gap-2 text-sm">
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.currentTarget.checked)}
      />
      {label}
    </label>
  );
}

function PriceSetting({
  value,
  onChange,
}: {
  value: JsonValue | undefined;
  onChange: (value: JsonValue | undefined) => void;
}) {
  if (!object(value)) {
    return (
      <button type="button" onClick={() => onChange({ mode: "flat", amount: 0, currency: "" })}>
        Add price adjustment
      </button>
    );
  }
  return (
    <fieldset className="grid gap-2 rounded-md border border-current/30 p-2">
      <legend>Price adjustment</legend>
      <SelectSetting
        label="Price mode"
        value={value.mode}
        options={["flat", "quantity", "percentage"]}
        onChange={(mode) => onChange({ ...value, mode })}
      />
      <NumberSetting
        label={value.mode === "percentage" ? "Basis points" : "Currency minor units"}
        value={value.amount}
        onChange={(amount) => onChange({ ...value, amount })}
      />
      <TextSetting
        label="Currency code"
        value={value.currency}
        onChange={(currency) => onChange({ ...value, currency })}
      />
      <button type="button" onClick={() => onChange(undefined)}>
        Remove price adjustment
      </button>
    </fieldset>
  );
}

function OptionsSetting({
  field,
  onChange,
}: {
  field: JsonObject;
  onChange: (field: JsonObject) => void;
}) {
  const options = Array.isArray(field.options) ? field.options : [];
  const defaults = Array.isArray(field.defaultOptions) ? field.defaultOptions : [];
  function replaceOption(index: number, option: JsonObject) {
    const previous = options[index];
    const oldKey = object(previous) ? previous.key : undefined;
    const next = {
      ...field,
      options: options.map((entry, position) => (position === index ? option : entry)),
    };
    onChange({
      ...next,
      ...(field.type === "choice" &&
      typeof oldKey === "string" &&
      typeof option.key === "string" &&
      field.defaultOption === oldKey
        ? { defaultOption: option.key }
        : null),
      ...(field.type === "checkbox" && typeof oldKey === "string" && typeof option.key === "string"
        ? { defaultOptions: defaults.map((key) => (key === oldKey ? option.key : key)) }
        : null),
    });
  }
  function removeOption(index: number, key: JsonValue | undefined) {
    const next = {
      ...field,
      options: options.filter((_, position) => position !== index),
      ...(field.type === "checkbox"
        ? { defaultOptions: defaults.filter((entry) => entry !== key) }
        : null),
    };
    onChange(
      field.type === "choice" && field.defaultOption === key
        ? property(next, "defaultOption", undefined)
        : next,
    );
  }
  return (
    <div className="grid gap-3">
      {options.map(
        (option, index) =>
          object(option) && (
            <fieldset key={index} className="grid gap-2 rounded-md border border-current/30 p-2">
              <legend>Option {index + 1}</legend>
              <TextSetting
                label="Option key"
                value={option.key}
                onChange={(key) => replaceOption(index, { ...option, key })}
              />
              <TextSetting
                label="Option label"
                value={option.label}
                onChange={(label) => replaceOption(index, { ...option, label })}
              />
              <ToggleSetting
                label="Hidden"
                checked={option.hidden === true}
                onChange={(hidden) => replaceOption(index, { ...option, hidden })}
              />
              {field.type === "choice" ? (
                <ToggleSetting
                  label="Default option"
                  checked={field.defaultOption === option.key}
                  onChange={(checked) =>
                    onChange(property(field, "defaultOption", checked ? option.key : undefined))
                  }
                />
              ) : (
                <ToggleSetting
                  label="Default option"
                  checked={defaults.includes(option.key)}
                  onChange={(checked) => {
                    const next = defaults.filter((entry) => entry !== option.key);
                    onChange({ ...field, defaultOptions: checked ? [...next, option.key] : next });
                  }}
                />
              )}
              <PriceSetting
                value={option.price}
                onChange={(price) => replaceOption(index, property(option, "price", price))}
              />
              <button type="button" onClick={() => removeOption(index, option.key)}>
                Remove option
              </button>
            </fieldset>
          ),
      )}
      <button
        type="button"
        onClick={() =>
          onChange({
            ...field,
            options: [...options, { key: uniqueKey(options, "option"), label: "New option" }],
          })
        }
      >
        Add option
      </button>
    </div>
  );
}

function FieldSettings({
  field,
  onChange,
  onRemove,
}: {
  field: JsonObject;
  onChange: (field: JsonObject) => void;
  onRemove: () => void;
}) {
  const set = (key: string, value: JsonValue | undefined) => onChange(property(field, key, value));
  return (
    <fieldset className="grid gap-3 rounded-md border border-current/30 p-3">
      <legend>{typeof field.label === "string" ? field.label : "Field"}</legend>
      <TextSetting label="Field key" value={field.key} onChange={(value) => set("key", value)} />
      <TextSetting label="Title" value={field.label} onChange={(value) => set("label", value)} />
      <TextSetting
        label="Description (HTML supported)"
        value={field.description}
        onChange={(value) => set("description", value)}
      />
      {field.type !== "heading" && (
        <>
          <SelectSetting
            label="Title style"
            value={field.titleStyle}
            options={["label", "heading", "hidden"]}
            onChange={(value) => set("titleStyle", value)}
          />
          <ToggleSetting
            label="Required"
            checked={field.required === true}
            onChange={(value) => set("required", value)}
          />
        </>
      )}
      {field.type === "choice" && (
        <SelectSetting
          label="Display"
          value={field.display}
          options={["select", "radio", "images"]}
          onChange={(value) => set("display", value)}
        />
      )}
      {(field.type === "choice" || field.type === "checkbox") && (
        <OptionsSetting field={field} onChange={onChange} />
      )}
      {field.type === "text" && (
        <>
          <SelectSetting
            label="Text format"
            value={field.format}
            options={["short", "long"]}
            onChange={(value) => set("format", value)}
          />
          <SelectSetting
            label="Restriction"
            value={field.restriction}
            options={["any", "letters", "numbers", "alphanumeric", "email"]}
            onChange={(value) => set("restriction", value)}
          />
          <TextSetting
            label="Placeholder"
            value={field.placeholder}
            onChange={(value) => set("placeholder", value)}
          />
          <NumberSetting
            label="Maximum length"
            value={field.maxLength ?? 200}
            onChange={(value) => set("maxLength", value)}
          />
        </>
      )}
      {field.type === "file" && (
        <>
          <NumberSetting
            label="Maximum bytes"
            value={field.maxBytes}
            onChange={(value) => set("maxBytes", value)}
          />
          {(["image/jpeg", "image/png", "application/pdf"] as const).map((mime) => {
            const selected = Array.isArray(field.mimeTypes) ? field.mimeTypes : [];
            return (
              <ToggleSetting
                key={mime}
                label={mime}
                checked={selected.includes(mime)}
                onChange={(checked) =>
                  set(
                    "mimeTypes",
                    checked ? [...selected, mime] : selected.filter((value) => value !== mime),
                  )
                }
              />
            );
          })}
        </>
      )}
      {field.type === "date" && (
        <>
          <TextSetting
            label="Earliest date (YYYY-MM-DD)"
            value={field.minDate}
            onChange={(value) => set("minDate", value || undefined)}
          />
          <TextSetting
            label="Latest date (YYYY-MM-DD)"
            value={field.maxDate}
            onChange={(value) => set("maxDate", value || undefined)}
          />
        </>
      )}
      {field.type === "quantity" && (
        <>
          <NumberSetting
            label="Minimum quantity"
            value={field.min}
            onChange={(value) => set("min", value)}
          />
          <NumberSetting
            label="Maximum quantity"
            value={field.max}
            onChange={(value) => set("max", value)}
          />
          <NumberSetting
            label="Prefilled quantity"
            value={field.defaultQuantity}
            onChange={(value) => set("defaultQuantity", value ?? undefined)}
          />
        </>
      )}
      {field.type === "customer-price" && (
        <>
          <TextSetting
            label="Currency code"
            value={field.currency}
            onChange={(value) => set("currency", value)}
          />
          <NumberSetting
            label="Minimum minor units"
            value={field.minAmount}
            onChange={(value) => set("minAmount", value)}
          />
          <NumberSetting
            label="Maximum minor units"
            value={field.maxAmount}
            onChange={(value) => set("maxAmount", value)}
          />
          <NumberSetting
            label="Prefilled price (minor units)"
            value={field.defaultAmount}
            onChange={(value) => set("defaultAmount", value ?? undefined)}
          />
        </>
      )}
      {["text", "date", "quantity", "file"].includes(String(field.type)) && (
        <PriceSetting value={field.price} onChange={(value) => set("price", value)} />
      )}
      <button type="button" onClick={onRemove}>
        Remove field
      </button>
    </fieldset>
  );
}

/** Structured CMS editor. The server validates the resulting field definitions. */
export function ProductAddOnStructuredFields({
  value,
  onChange,
  disabled,
}: {
  value: JsonValue;
  onChange: (value: JsonValue) => void;
  disabled?: boolean;
}) {
  const fields = Array.isArray(value) ? value : [];
  function update(fields: Array<JsonValue>) {
    onChange(z.json().parse(fields));
  }
  return (
    <fieldset disabled={disabled || !Array.isArray(value)} className="grid gap-3">
      <legend>Field settings</legend>
      {fields.map(
        (field, index) =>
          object(field) && (
            <FieldSettings
              key={index}
              field={field}
              onChange={(next) =>
                update(fields.map((entry, position) => (position === index ? next : entry)))
              }
              onRemove={() => update(fields.filter((_, position) => position !== index))}
            />
          ),
      )}
      <label className="grid gap-1 text-sm">
        Add field
        <select
          className={controlClass}
          value=""
          onChange={(event) => {
            const type = z.enum(fieldTypes).safeParse(event.currentTarget.value);
            if (type.success) {
              update([...fields, newField(type.data, uniqueKey(fields, "field"))]);
            }
          }}
        >
          <option value="">Choose field type</option>
          {fieldTypes.map((type) => (
            <option key={type} value={type}>
              {type}
            </option>
          ))}
        </select>
      </label>
    </fieldset>
  );
}
