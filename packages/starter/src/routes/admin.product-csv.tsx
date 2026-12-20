import { hasPermission } from "@tanstack/cms-core";
import { AdminShell } from "@tanstack/cms-ui-react/primitives";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { z } from "zod";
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
  const isStaff =
    (session.isAdmin || session.role === "editor") &&
    !session.agent &&
    !session.scope?.apiKeyId &&
    !session.scope?.collections;
  const canRead = isStaff && hasPermission(session, "content.read");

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
        Export simple products with one variant in the WooCommerce 11.3.2 product CSV column order.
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
      <p role="status" aria-live="polite">
        {message}
      </p>
    </div>
  );

  return canRead ? <AdminShell>{content}</AdminShell> : <main>{content}</main>;
}
