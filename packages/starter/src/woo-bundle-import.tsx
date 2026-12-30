import type { JsonValue } from "@tanstack/cms-core";
import { importWooProductBundle } from "@tancommerce/product-bundles/definition";
import { useState } from "react";

/** Convert a reviewed Woo product without modifying the CMS field until confirmed. */
export function WooBundleImport({
  disabled,
  replace,
}: {
  disabled?: boolean;
  replace: (components: JsonValue) => void;
}) {
  const [source, setSource] = useState("");
  const [mapping, setMapping] = useState("");
  const [preview, setPreview] = useState<ReturnType<typeof importWooProductBundle> | null>(null);
  const [message, setMessage] = useState("");
  function convert() {
    try {
      setPreview(importWooProductBundle(JSON.parse(source), JSON.parse(mapping)));
      setMessage("Review the complete configuration before replacing components.");
    } catch (error) {
      setPreview(null);
      setMessage(
        error instanceof Error ? "Conversion rejected. " + error.message : "Conversion rejected.",
      );
    }
  }
  return (
    <details className="grid gap-2">
      <summary>Convert WooCommerce REST bundle</summary>
      <label className="grid gap-1">
        WooCommerce bundle product JSON
        <textarea
          disabled={disabled}
          value={source}
          onChange={(event) => {
            setSource(event.currentTarget.value);
            setPreview(null);
          }}
        />
      </label>
      <label className="grid gap-1">
        Destination mapping JSON
        <textarea
          disabled={disabled}
          value={mapping}
          placeholder='{"currency":"USD","baseAmount":0,"products":{"12":"product-id"},"variants":{},"shipping":{"mode":"unassembled"}}'
          onChange={(event) => {
            setMapping(event.currentTarget.value);
            setPreview(null);
          }}
        />
      </label>
      <button type="button" disabled={disabled || !source || !mapping} onClick={convert}>
        Preview bundle conversion
      </button>
      {preview ? (
        <>
          <pre className="overflow-auto">{JSON.stringify(preview, null, 2)}</pre>
          <p>
            Set the currency, base amount, layout, cart editing, limits and shipping on the bundle
            document to match this preview.
          </p>
          <button
            type="button"
            disabled={disabled}
            onClick={() => {
              replace(preview.components);
              setMessage("Components replaced. Apply the remaining settings before saving.");
            }}
          >
            Replace components with preview
          </button>
        </>
      ) : null}
      <p role="status">{message}</p>
    </details>
  );
}
