import { useState } from "react";
import { z } from "zod";
import { checkoutCommand } from "./checkout-client.ts";

const resultSchema = z.object({
  status: z.enum(["ready", "updated"]),
  token: z.hash("sha256"),
  changed: z.int().nonnegative(),
  unchanged: z.int().nonnegative(),
  changes: z.array(z.object({ sku: z.string(), previous: z.string(), mpn: z.string() })).max(500),
  ignoredColumns: z.array(z.string()),
});

export function AdminProductMpnCsv() {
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
        "tancommerceUpdateProductMpnCsv",
        { csv, ...(apply && preview ? { applyToken: preview.token } : null) },
        resultSchema,
      );
      setPreview(apply ? undefined : result);
      setConfirmed(false);
      if (apply) {
        setMessage(`Updated ${result.changed} catalog records. ${result.unchanged} unchanged.`);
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
    <section aria-labelledby="mpn-csv-heading">
      <h2 id="mpn-csv-heading">Update product and variation MPNs</h2>
      <p>
        Only SKU and MPN columns are applied. Other columns are ignored. An empty MPN clears the
        value.
      </p>
      <label>
        MPN update CSV
        <input
          type="file"
          accept=".csv,text/csv"
          disabled={busy}
          onChange={(event) => void selectFile(event.currentTarget.files?.[0])}
        />
      </label>
      <button type="button" disabled={!csv || busy} onClick={() => void run(false)}>
        Preview MPN updates
      </button>
      {preview && (
        <>
          <p>
            {preview.changed} changes, {preview.unchanged} unchanged. Ignored columns:{" "}
            {preview.ignoredColumns.join(", ") || "none"}.
          </p>
          <ul aria-label="MPN changes">
            {preview.changes.map(({ sku, previous, mpn }) => (
              <li key={sku}>
                {sku} · {previous || "(empty)"} → {mpn || "(empty)"}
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
            Confirm these MPN updates
          </label>
          <button type="button" disabled={!confirmed || busy} onClick={() => void run(true)}>
            Apply MPN updates
          </button>
        </>
      )}
      {message && <p role="status">{message}</p>}
    </section>
  );
}
