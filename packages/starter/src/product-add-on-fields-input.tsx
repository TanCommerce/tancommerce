import type { FieldInputProps, JsonValue } from "@tanstack/cms-core";
import { ImageField } from "@tanstack/cms-ui-react";
import {
  exportAddOnFields,
  importAddOnFields,
  importWooAddOnFields,
  mergeAddOnFields,
} from "@tancommerce/product-add-ons/definition";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { ProductAddOnStructuredFields } from "./product-add-on-structured-fields.tsx";

function formatFields(value: JsonValue) {
  return typeof value === "string" ? value : JSON.stringify(value ?? [], null, 2);
}

const imageChoice = z.object({
  key: z.string(),
  label: z.string(),
  type: z.literal("choice"),
  display: z.literal("images"),
  options: z.array(z.object({ key: z.string(), label: z.string(), image: z.string().optional() })),
});

/** CMS field renderer for editing and transferring add-on definitions. */
export function ProductAddOnFieldsInput({ value, onChange, disabled }: FieldInputProps) {
  const [draft, setDraft] = useState(() => formatFields(value));
  const [transfer, setTransfer] = useState("");
  const [wooData, setWooData] = useState("");
  const [wooCurrency, setWooCurrency] = useState("");
  const [message, setMessage] = useState("");
  const [selectedImage, setSelectedImage] = useState("");
  const committed = useRef(JSON.stringify(value));
  const imageOptions = (Array.isArray(value) ? value : []).flatMap((field) => {
    const parsed = imageChoice.safeParse(field);
    return parsed.success
      ? parsed.data.options.map((option) => ({
          id: JSON.stringify([parsed.data.key, option.key]),
          label: parsed.data.label + " · " + option.label,
          image: option.image ?? "",
          fieldKey: parsed.data.key,
          optionKey: option.key,
        }))
      : [];
  });
  const imageOption = imageOptions.find((option) => option.id === selectedImage);
  useEffect(() => {
    const next = JSON.stringify(value);
    if (next !== committed.current) {
      committed.current = next;
      setDraft(formatFields(value));
    }
  }, [value]);

  function update(next: JsonValue) {
    committed.current = JSON.stringify(next);
    onChange(next);
  }

  function edit(text: string) {
    setDraft(text);
    try {
      const parsed: unknown = JSON.parse(text);
      update(z.json().parse(parsed));
    } catch {
      update(text);
    }
  }

  function exportFields() {
    try {
      setTransfer(exportAddOnFields(value));
      setMessage("Export ready. Copy the text below.");
    } catch {
      setMessage("Correct the field definitions before exporting.");
    }
  }

  function convertWooFields() {
    try {
      const source: unknown = JSON.parse(wooData);
      const fields = importWooAddOnFields(source, { currency: wooCurrency.trim().toUpperCase() });
      setTransfer(exportAddOnFields(fields));
      setMessage(
        "WooCommerce fields converted. Review the transfer data before appending or replacing.",
      );
    } catch (error) {
      setMessage(
        error instanceof Error ? "Conversion rejected. " + error.message : "Conversion rejected.",
      );
    }
  }

  function importFields(mode: "append" | "replace") {
    try {
      const fields = mergeAddOnFields(value ?? [], importAddOnFields(transfer), mode);
      const next = JSON.stringify(fields, null, 2);
      setDraft(next);
      // The validated fields contain only JSON values.
      update(z.json().parse(fields));
      setMessage("Fields imported. Save the group to apply the change.");
    } catch {
      setMessage("Import rejected. Check the format, field definitions and duplicate keys.");
    }
  }

  function updateImage(image: string) {
    if (!imageOption || !Array.isArray(value)) {
      return;
    }
    const fields = value.map((field) => {
      if (
        !field ||
        typeof field !== "object" ||
        Array.isArray(field) ||
        field.key !== imageOption.fieldKey ||
        !Array.isArray(field.options)
      ) {
        return field;
      }
      return {
        ...field,
        options: field.options.map((option) =>
          option &&
          typeof option === "object" &&
          !Array.isArray(option) &&
          option.key === imageOption.optionKey
            ? image
              ? { ...option, image }
              : Object.fromEntries(Object.entries(option).filter(([key]) => key !== "image"))
            : option,
        ),
      };
    });
    const next = z.json().parse(fields);
    update(next);
    setDraft(formatFields(next));
    setMessage("Image selected. Save the group to apply the change.");
  }

  return (
    <div className="grid gap-3">
      <ProductAddOnStructuredFields
        value={value ?? []}
        disabled={disabled}
        onChange={(next) => {
          update(next);
          setDraft(formatFields(next));
        }}
      />
      <details>
        <summary>Advanced field JSON</summary>
        <label className="grid gap-1">
          Field definitions
          <textarea
            value={draft}
            disabled={disabled}
            rows={8}
            onChange={(event) => edit(event.currentTarget.value)}
            className="rounded-md border border-current/30 bg-transparent p-2 font-mono text-xs"
          />
        </label>
      </details>
      {imageOptions.length > 0 && (
        <div className="grid gap-2">
          <label className="grid gap-1">
            Image choice
            <select
              value={imageOption?.id ?? ""}
              disabled={disabled}
              onChange={(event) => setSelectedImage(event.currentTarget.value)}
              className="rounded-md border border-current/30 bg-transparent p-2"
            >
              <option value="">Select an option</option>
              {imageOptions.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          {imageOption && !disabled && (
            <ImageField value={imageOption.image} onChange={updateImage} />
          )}
        </div>
      )}
      <button
        type="button"
        disabled={disabled}
        onClick={exportFields}
        className="w-fit rounded-md border border-current/30 px-3 py-2"
      >
        Export fields
      </button>
      <label className="grid gap-1">
        Field transfer data
        <textarea
          value={transfer}
          rows={5}
          disabled={disabled}
          onChange={(event) => setTransfer(event.currentTarget.value)}
          className="rounded-md border border-current/30 bg-transparent p-2 font-mono text-xs"
        />
      </label>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={disabled || !transfer}
          onClick={() => importFields("append")}
          className="rounded-md border border-current/30 px-3 py-2"
        >
          Append imported fields
        </button>
        <button
          type="button"
          disabled={disabled || !transfer}
          onClick={() => importFields("replace")}
          className="rounded-md border border-current/30 px-3 py-2"
        >
          Replace fields with import
        </button>
      </div>
      <details className="grid gap-2">
        <summary>Convert WooCommerce REST add-ons</summary>
        <label className="grid gap-1">
          Source store currency
          <input
            value={wooCurrency}
            maxLength={3}
            disabled={disabled}
            onChange={(event) => setWooCurrency(event.currentTarget.value.toUpperCase())}
            className="rounded-md border border-current/30 bg-transparent p-2"
          />
        </label>
        <label className="grid gap-1">
          WooCommerce edit-context add-ons array
          <textarea
            value={wooData}
            rows={5}
            disabled={disabled}
            onChange={(event) => setWooData(event.currentTarget.value)}
            className="rounded-md border border-current/30 bg-transparent p-2 font-mono text-xs"
          />
        </label>
        <button
          type="button"
          disabled={disabled || !wooData || wooCurrency.length !== 3}
          onClick={convertWooFields}
          className="w-fit rounded-md border border-current/30 px-3 py-2"
        >
          Convert to transfer data
        </button>
      </details>
      <p role="status">{message}</p>
    </div>
  );
}
