import { hasPermission } from "@tanstack/cms-core";
import { AdminShell } from "@tanstack/cms-ui-react/primitives";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { z } from "zod";
import { AdminVariationCsv } from "../admin-variation-csv.tsx";
import { AdminProductMpnCsv } from "../admin-product-mpn-csv.tsx";
import { AdminProductTaxonomyBulkEdit } from "../admin-product-taxonomy-bulk-edit.tsx";
import { privateHeaders } from "../checkout-client.ts";
import "../admin-commerce.css";

const exportResult = z.object({
  csv: z.string(),
  count: z.number().int().nonnegative(),
  unsupported: z.array(
    z.object({
      productId: z.string(),
      title: z.string(),
      productType: z.string(),
      reason: z.string(),
    }),
  ),
  omissions: z.array(
    z.object({ productId: z.string(), title: z.string(), field: z.string(), reason: z.string() }),
  ),
  limitations: z.array(z.string()),
});
const importPreviewResult = z.object({
  status: z.enum(["ready", "invalid"]),
  count: z.number().int().nonnegative(),
  existing: z.number().int().nonnegative(),
  errors: z.array(
    z.object({ row: z.number().int().positive(), field: z.string(), message: z.string() }),
  ),
  warnings: z
    .array(z.object({ row: z.number().int().positive(), field: z.string(), message: z.string() }))
    .default([]),
});
const importResultSchema = z.object({
  status: z.enum(["imported", "invalid"]),
  imported: z.number().int().nonnegative(),
  updated: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
  errors: z.array(
    z.object({ row: z.number().int().positive(), field: z.string(), message: z.string() }),
  ),
  warnings: z
    .array(z.object({ row: z.number().int().positive(), field: z.string(), message: z.string() }))
    .default([]),
});
const fallbackCurrencies = ["USD", "EUR", "GBP", "NGN", "GHS", "KES", "ZAR", "JPY"] as const;
const PRODUCT_CSV_IMPORT_MAX_BYTES = 1_048_576;
type ProductCsvImportInput = {
  csv: string;
  defaultCurrency?: (typeof fallbackCurrencies)[number];
  updateExisting: boolean;
};

function isFallbackCurrency(value: string): value is (typeof fallbackCurrencies)[number] {
  return fallbackCurrencies.some((currency) => currency === value);
}

async function postImportOp<T>(name: string, input: ProductCsvImportInput, schema: z.ZodType<T>) {
  const response = await fetch(new URL(`/api/cms/v1/ops/${name}`, window.location.origin), {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify(input),
    cache: "no-store",
  });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error("Product import was denied or unavailable.");
  }
  return z.object({ result: schema }).parse(body).result;
}

function downloadCsv(csv: string) {
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "tancommerce-products.csv";
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

export const Route = createFileRoute("/admin/product-csv")({
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Product CSV · Admin" }] }),
  component: ProductCsv,
});

function ProductCsv() {
  const { session } = Route.useRouteContext();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [result, setResult] = useState<z.infer<typeof exportResult>>();
  const [csv, setCsv] = useState("");
  const [fileName, setFileName] = useState("");
  const [defaultCurrency, setDefaultCurrency] = useState<(typeof fallbackCurrencies)[number] | "">(
    "",
  );
  const [updateExisting, setUpdateExisting] = useState(false);
  const [importBusy, setImportBusy] = useState(false);
  const [importMessage, setImportMessage] = useState("");
  const [importPreview, setImportPreview] = useState<z.infer<typeof importPreviewResult>>();
  const [importResult, setImportResult] = useState<z.infer<typeof importResultSchema>>();
  const isStaff =
    (session.isAdmin || session.role === "editor") &&
    !session.agent &&
    !session.scope?.apiKeyId &&
    !session.scope?.collections;
  const canRead = isStaff && hasPermission(session, "content.read");
  const canPublish = isStaff && hasPermission(session, "content.publish");

  function invalidateImportPreview() {
    setImportPreview(undefined);
    setImportResult(undefined);
    setImportMessage("");
  }

  async function selectCsv(file: File | undefined) {
    invalidateImportPreview();
    setCsv("");
    setFileName("");
    if (!file) {
      return;
    }
    if (file.size > PRODUCT_CSV_IMPORT_MAX_BYTES) {
      setImportMessage("Choose a CSV no larger than 1 MiB.");
      return;
    }
    try {
      const contents = await file.text();
      setCsv(contents);
      setFileName(file.name);
      setImportMessage(`Loaded ${file.name}. Preview it before importing.`);
    } catch {
      setImportMessage("The selected CSV file could not be read.");
    }
  }

  async function previewImport() {
    if (!csv) {
      return;
    }
    setImportBusy(true);
    setImportResult(undefined);
    setImportMessage("Validating CSV without changing products.");
    try {
      const preview = await postImportOp(
        "tancommercePreviewProductsCsvImport",
        {
          csv,
          ...(defaultCurrency ? { defaultCurrency } : null),
          updateExisting,
        },
        importPreviewResult,
      );
      setImportPreview(preview);
      setImportMessage(
        preview.status === "ready"
          ? `Preview ready for ${preview.count} row${preview.count === 1 ? "" : "s"}. No products were changed.`
          : `Found ${preview.errors.length} import issue${preview.errors.length === 1 ? "" : "s"}. No products were changed.`,
      );
    } catch {
      setImportPreview(undefined);
      setImportMessage(
        "The CSV could not be validated. Check staff access and the store configuration.",
      );
    } finally {
      setImportBusy(false);
    }
  }

  async function importProducts() {
    if (!csv || importPreview?.status !== "ready") {
      return;
    }
    setImportBusy(true);
    setImportResult(undefined);
    setImportMessage("Importing product rows atomically.");
    try {
      const imported = await postImportOp(
        "tancommerceImportProductsCsv",
        {
          csv,
          ...(defaultCurrency ? { defaultCurrency } : null),
          updateExisting,
        },
        importResultSchema,
      );
      setImportResult(imported);
      setImportPreview(undefined);
      setImportMessage(
        imported.status === "imported"
          ? `Imported ${imported.imported}, updated ${imported.updated}, and skipped ${imported.skipped} row${imported.imported + imported.updated + imported.skipped === 1 ? "" : "s"}.`
          : `Import stopped with ${imported.errors.length} issue${imported.errors.length === 1 ? "" : "s"}. No product changes were committed.`,
      );
    } catch {
      setImportPreview(undefined);
      setImportMessage("The import could not be completed. No partial transaction was accepted.");
    } finally {
      setImportBusy(false);
    }
  }

  async function exportProducts() {
    setBusy(true);
    setMessage("Preparing product CSV export.");
    setResult(undefined);
    try {
      const url = new URL("/api/cms/v1/ops/tancommerceExportProductsCsv", window.location.origin);
      url.searchParams.set("input", "{}");
      const response = await fetch(url, {
        headers: { accept: "application/json" },
        cache: "no-store",
      });
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error("Product export was denied or unavailable.");
      }
      const exported = z.object({ result: exportResult }).parse(body).result;
      downloadCsv(exported.csv);
      setResult(exported);
      setMessage(
        `Downloaded ${exported.count} supported product row${exported.count === 1 ? "" : "s"}. ` +
          `${exported.unsupported.length} product${exported.unsupported.length === 1 ? " was" : "s were"} skipped and ` +
          `${exported.omissions.length} field value${exported.omissions.length === 1 ? " was" : "s were"} omitted.`,
      );
    } catch {
      setMessage("The products could not be exported. Check CMS staff access and product data.");
    } finally {
      setBusy(false);
    }
  }

  const content = (
    <div className="cms-commerce-admin">
      <h1>Product CSV</h1>
      <p>
        Export simple products with one variant in the WooCommerce 11.4.1 product CSV column order.
        The additional TanCommerce currency column preserves per-variant prices when the file is
        used outside WooCommerce.
      </p>
      {canRead ? (
        <section aria-labelledby="product-csv-export-heading">
          <h2 id="product-csv-export-heading">Export products</h2>
          <p>
            Products with unsupported types or ambiguous variant data are listed after export.
            Host-resolved image URLs and private download links are never inferred from CMS asset
            IDs.
          </p>
          <button type="button" disabled={busy} onClick={() => void exportProducts()}>
            {busy ? "Preparing export…" : "Export supported products CSV"}
          </button>
        </section>
      ) : (
        <p>Product CSV export requires CMS staff read permission.</p>
      )}
      {canPublish && <AdminProductMpnCsv />}
      {canPublish && <AdminVariationCsv />}
      {canPublish ? (
        <section aria-labelledby="product-csv-import-heading">
          <h2 id="product-csv-import-heading">Import products</h2>
          <p>
            Preview validates the complete file before writing. Imports support simple products with
            one SKU and use that SKU for matching. Existing SKUs are skipped unless updates are
            enabled. Published rows become visible when committed.
          </p>
          <label htmlFor="product-csv-file">WooCommerce product CSV</label>
          <input
            id="product-csv-file"
            type="file"
            accept=".csv,text/csv"
            disabled={importBusy}
            onChange={(event) => void selectCsv(event.currentTarget.files?.[0])}
          />
          {fileName ? <p>Selected file: {fileName}</p> : null}
          <label htmlFor="product-csv-currency">Fallback currency</label>
          <select
            id="product-csv-currency"
            value={defaultCurrency}
            disabled={importBusy}
            onChange={(event) => {
              invalidateImportPreview();
              const currency = event.currentTarget.value;
              setDefaultCurrency(isFallbackCurrency(currency) ? currency : "");
            }}
          >
            <option value="">Select only if the CSV has no TanCommerce currency column</option>
            {fallbackCurrencies.map((currency) => (
              <option key={currency} value={currency}>
                {currency}
              </option>
            ))}
          </select>
          <label>
            <input
              type="checkbox"
              checked={updateExisting}
              disabled={importBusy}
              onChange={(event) => {
                invalidateImportPreview();
                setUpdateExisting(event.currentTarget.checked);
              }}
            />
            Update an existing simple product when its SKU matches
          </label>
          <div>
            <button
              type="button"
              disabled={importBusy || !csv}
              onClick={() => void previewImport()}
            >
              {importBusy ? "Working…" : "Preview product CSV import"}
            </button>
            <button
              type="button"
              disabled={importBusy || !csv || importPreview?.status !== "ready"}
              onClick={() => void importProducts()}
            >
              Import previewed products
            </button>
          </div>
          {importPreview?.status === "ready" ? (
            <p>
              {importPreview.count} row{importPreview.count === 1 ? "" : "s"} validated.
              {importPreview.existing > 0
                ? ` ${importPreview.existing} existing SKU match${importPreview.existing === 1 ? "" : "es"} will ${updateExisting ? "be updated" : "be skipped"}.`
                : ""}
            </p>
          ) : null}
          {importPreview?.errors.length ? (
            <ul aria-label="Product CSV import issues">
              {importPreview.errors.map((item, index) => (
                <li key={`${item.row}-${item.field}-${index}`}>
                  Row {item.row}, {item.field}: {item.message}
                </li>
              ))}
            </ul>
          ) : null}
          {importResult?.errors.length ? (
            <ul aria-label="Product CSV import errors">
              {importResult.errors.map((item, index) => (
                <li key={`${item.row}-${item.field}-${index}`}>
                  Row {item.row}, {item.field}: {item.message}
                </li>
              ))}
            </ul>
          ) : null}
          {(importResult?.warnings ?? importPreview?.warnings ?? []).length ? (
            <ul aria-label="Product CSV import warnings">
              {(importResult?.warnings ?? importPreview?.warnings ?? []).map((item, index) => (
                <li key={`${item.row}-${item.field}-${index}`}>
                  Row {item.row}, {item.field}: {item.message}
                </li>
              ))}
            </ul>
          ) : null}
          <p role="status" aria-label="Product import status" aria-live="polite">
            {importMessage}
          </p>
        </section>
      ) : (
        <p>Product CSV import requires CMS staff publish permission.</p>
      )}
      {canPublish ? <AdminProductTaxonomyBulkEdit /> : null}
      {result ? (
        <>
          {result.unsupported.length > 0 ? (
            <section aria-labelledby="product-csv-skipped-heading">
              <h2 id="product-csv-skipped-heading">Skipped products</h2>
              <ul>
                {result.unsupported.map((item) => (
                  <li key={item.productId}>
                    {item.title} ({item.productType}): {item.reason}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {result.omissions.length > 0 ? (
            <section aria-labelledby="product-csv-omitted-heading">
              <h2 id="product-csv-omitted-heading">Omitted field values</h2>
              <ul>
                {result.omissions.map((item, index) => (
                  <li key={`${item.productId}-${item.field}-${index}`}>
                    {item.title}, {item.field}: {item.reason}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          <section aria-labelledby="product-csv-limitations-heading">
            <h2 id="product-csv-limitations-heading">Current export limits</h2>
            <ul>
              {result.limitations.map((limitation) => (
                <li key={limitation}>{limitation}</li>
              ))}
            </ul>
          </section>
        </>
      ) : null}
      <p role="status" aria-label="Product export status" aria-live="polite">
        {message}
      </p>
    </div>
  );

  return canRead ? <AdminShell>{content}</AdminShell> : <main>{content}</main>;
}
