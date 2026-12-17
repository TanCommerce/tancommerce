import { hasPermission } from "@tanstack/cms-core";
import { AdminShell } from "@tanstack/cms-ui-react/primitives";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { z } from "zod";
import { privateHeaders } from "../checkout-client.ts";
import "../admin-commerce.css";

const MAX_IMPORT_BYTES = 1_048_576;
const issue = z.object({
  row: z.number().int().positive(),
  field: z.string(),
  message: z.string(),
});
const operationResult = z.object({
  status: z.enum(["ready", "invalid", "imported"]),
  count: z.number().int().nonnegative(),
  errors: z.array(issue),
});
const exportResult = z.object({ csv: z.string(), count: z.number().int().nonnegative() });

async function postTaxRateOperation(name: string, csv: string) {
  const response = await fetch("/api/cms/v1/ops/" + name, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    cache: "no-store",
    body: JSON.stringify({ csv }),
  });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error("Tax-rate CSV operation was denied or unavailable.");
  }
  return z.object({ result: operationResult }).parse(body).result;
}

function downloadCsv(csv: string) {
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "tancommerce-tax-rates.csv";
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

export const Route = createFileRoute("/admin/tax-rates")({
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Tax rates · Admin" }] }),
  component: TaxRates,
});

function TaxRates() {
  const { session } = Route.useRouteContext();
  const [file, setFile] = useState<File>();
  const [csv, setCsv] = useState<string>();
  const [preview, setPreview] = useState<z.infer<typeof operationResult>>();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const isTaxRateStaff =
    (session.isAdmin || session.role === "editor") &&
    !session.agent &&
    !session.scope?.apiKeyId &&
    !session.scope?.collections;
  const canRead = isTaxRateStaff && hasPermission(session, "content.read");
  const canPublish = isTaxRateStaff && hasPermission(session, "content.publish");

  function selectFile(nextFile?: File) {
    setFile(nextFile);
    setCsv(undefined);
    setPreview(undefined);
    setMessage("");
  }

  async function previewImport() {
    if (!file || file.size === 0) {
      setMessage("Choose a non-empty tax-rate CSV file.");
      return;
    }
    if (file.size > MAX_IMPORT_BYTES) {
      setMessage("The CSV exceeds the 1 MiB import limit.");
      return;
    }
    setBusy(true);
    setMessage("Validating tax-rate rows.");
    try {
      const contents = await file.text();
      const result = await postTaxRateOperation("tancommercePreviewTaxRateCsv", contents);
      setCsv(contents);
      setPreview(result);
      setMessage(
        result.status === "ready"
          ? result.count === 0
            ? "The CSV is valid and contains no tax-rate rows."
            : `${result.count} tax-rate row${result.count === 1 ? "" : "s"} passed validation.`
          : `Found ${result.errors.length} issue${result.errors.length === 1 ? "" : "s"}. No rates were imported.`,
      );
    } catch {
      setCsv(undefined);
      setPreview(undefined);
      setMessage("The CSV could not be validated. Check the file and CMS staff access.");
    } finally {
      setBusy(false);
    }
  }

  async function importRates() {
    if (!csv || preview?.status !== "ready" || preview.count === 0) {
      return;
    }
    setBusy(true);
    setMessage("Importing tax rates.");
    try {
      const result = await postTaxRateOperation("tancommerceImportTaxRateCsv", csv);
      setPreview(result);
      setMessage(
        result.status === "imported"
          ? `Imported ${result.count} tax-rate row${result.count === 1 ? "" : "s"}.`
          : `The tax configuration changed or became invalid. Found ${result.errors.length} issue${result.errors.length === 1 ? "" : "s"}. No rates were imported.`,
      );
    } catch {
      setMessage("The tax rates were not imported. Reload and verify access before retrying.");
    } finally {
      setBusy(false);
    }
  }

  async function exportRates() {
    setBusy(true);
    setMessage("Preparing tax-rate export.");
    try {
      const url = new URL("/api/cms/v1/ops/tancommerceExportTaxRates", window.location.origin);
      url.searchParams.set("input", "{}");
      const response = await fetch(url, {
        headers: { accept: "application/json" },
        cache: "no-store",
      });
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error("Tax-rate export was denied or unavailable.");
      }
      const result = z.object({ result: exportResult }).parse(body).result;
      downloadCsv(result.csv);
      setMessage(`Downloaded ${result.count} tax-rate row${result.count === 1 ? "" : "s"}.`);
    } catch {
      setMessage("The tax rates could not be exported. Check CMS staff access and configuration.");
    } finally {
      setBusy(false);
    }
  }

  const content = (
    <div className="cms-commerce-admin">
      <h1>Tax-rate CSV</h1>
      <p>
        Import or export the ten-column WooCommerce tax-rate format. Imports are limited to 5,000
        rows and 1 MiB, and rates with more than two decimal places are reported as unsupported.
      </p>
      {canPublish ? (
        <section aria-labelledby="tax-rate-import-heading">
          <h2 id="tax-rate-import-heading">Import tax rates</h2>
          <label htmlFor="tax-rate-csv-file">WooCommerce tax-rate CSV</label>
          <input
            id="tax-rate-csv-file"
            type="file"
            accept=".csv,text/csv"
            disabled={busy}
            onChange={(event) => selectFile(event.currentTarget.files?.[0])}
          />
          <div className="cms-commerce-admin__actions">
            <button type="button" disabled={busy || !file} onClick={() => void previewImport()}>
              {busy && preview === undefined ? "Validating…" : "Preview import"}
            </button>
            {preview?.status === "ready" ? (
              <button
                type="button"
                disabled={busy || preview.count === 0 || !csv}
                onClick={() => void importRates()}
              >
                {busy ? "Importing…" : `Import ${preview.count} tax rates`}
              </button>
            ) : null}
          </div>
          {preview?.errors.length ? (
            <ul aria-label="Tax-rate CSV validation issues">
              {preview.errors.slice(0, 100).map((item, index) => (
                <li key={`${item.row}-${item.field}-${index}`}>
                  Row {item.row}, {item.field}: {item.message}
                </li>
              ))}
              {preview.errors.length > 100 ? (
                <li>Showing 100 of {preview.errors.length} issues.</li>
              ) : null}
            </ul>
          ) : null}
        </section>
      ) : (
        <p>Tax-rate import requires CMS publish permission.</p>
      )}
      {canRead ? (
        <section aria-labelledby="tax-rate-export-heading">
          <h2 id="tax-rate-export-heading">Export tax rates</h2>
          <p>Only published tax rates are included.</p>
          <button type="button" disabled={busy} onClick={() => void exportRates()}>
            Export tax rates CSV
          </button>
        </section>
      ) : null}
      <p role="status" aria-live="polite">
        {message}
      </p>
    </div>
  );

  return canRead ? <AdminShell>{content}</AdminShell> : <main>{content}</main>;
}
