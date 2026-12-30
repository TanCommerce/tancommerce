import { useState } from "react";
import { z } from "zod";
import { checkoutCommand } from "./checkout-client.ts";

const resultSchema = z.object({
  status: z.enum(["ready", "updated"]),
  token: z.hash("sha256"),
  changed: z.int().nonnegative(),
  unchanged: z.int().nonnegative(),
  changes: z
    .array(
      z.object({
        sku: z.string(),
        fields: z.object({
          priceCents: z.int().optional(),
          salePriceEnabled: z.boolean().optional(),
          salePriceCents: z.string().optional(),
          inventory: z.int().optional(),
        }),
      }),
    )
    .max(500),
});

export function AdminVariationCsv() {
  const [csv, setCsv] = useState("");
  const [preview, setPreview] = useState<z.infer<typeof resultSchema>>();
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function selectFile(file?: File) {
    setCsv("");
    setPreview(undefined);
    setConfirmed(false);
    setMessage("");
    if (!file) {
      return;
    }
    if (file.size > 1_048_576) {
      setMessage("Choose a CSV no larger than 1 MiB.");
      return;
    }
    setBusy(true);
    try {
      setCsv(await file.text());
    } catch {
      setMessage("The CSV could not be read.");
    } finally {
      setBusy(false);
    }
  }

  async function run(apply: boolean) {
    if (!csv || busy || (apply && (!preview || !confirmed))) {
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      const result = await checkoutCommand(
        "tancommerceUpdateVariationCsv",
        { csv, ...(apply && preview ? { applyToken: preview.token } : null) },
        resultSchema,
      );
      setPreview(apply ? undefined : result);
      setConfirmed(false);
      if (apply) {
        setMessage(`Updated ${result.changed} variations. ${result.unchanged} unchanged.`);
      }
    } catch {
      setPreview(undefined);
      setConfirmed(false);
      setMessage("The update could not be confirmed. Review the catalog and preview again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="variation-csv-heading">
      <h2 id="variation-csv-heading">Update variation prices and stock</h2>
      <p>
        Supply SKU and Parent with Regular price, Sale price or Stock. Prices use each variation’s
        currency. Blank sale prices clear unscheduled sales. Stock updates require variation-level
        tracking. Other columns are unsupported.
      </p>
      <label>
        Variation update CSV
        <input
          type="file"
          accept=".csv,text/csv"
          disabled={busy}
          onChange={(event) => void selectFile(event.currentTarget.files?.[0])}
        />
      </label>
      <button type="button" disabled={!csv || busy} onClick={() => void run(false)}>
        Preview variation updates
      </button>
      {preview && (
        <>
          <p>
            {preview.changed} changes, {preview.unchanged} unchanged. Prices are in minor units.
          </p>
          <ul aria-label="Variation changes">
            {preview.changes.map(({ sku, fields }) => (
              <li key={sku}>
                {sku} ·{" "}
                {Object.entries(fields)
                  .map(([key, value]) => `${key}: ${value}`)
                  .join(", ")}
              </li>
            ))}
          </ul>
          <label>
            <input
              type="checkbox"
              checked={confirmed}
              disabled={busy}
              onChange={(event) => setConfirmed(event.currentTarget.checked)}
            />
            Confirm these variation updates
          </label>
          <button type="button" disabled={!confirmed || busy} onClick={() => void run(true)}>
            Apply variation updates
          </button>
        </>
      )}
      {message && <p role="status">{message}</p>}
    </section>
  );
}
