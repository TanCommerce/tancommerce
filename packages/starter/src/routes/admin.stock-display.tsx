import { hasPermission } from "@tanstack/cms-core";
import { AdminShell } from "@tanstack/cms-ui-react/primitives";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { useState } from "react";
import type { FormEvent } from "react";
import { z } from "zod";
import { checkoutCommand, privateHeaders } from "../checkout-client.ts";
import { cmsCheckoutRequest } from "../checkout-host.ts";
import "../admin-commerce.css";

const settingsSchema = z.object({
  hideOutOfStock: z.boolean(),
  stockDisplayFormat: z.enum(["always", "low_amount", "no_amount"]),
  lowStockThreshold: z.number().int().nonnegative().safe(),
  revision: z.number().int().nonnegative(),
});

const load = createServerFn({ method: "GET" }).handler(async () => {
  const response = await cmsCheckoutRequest(getRequest(), "tancommerceGetStockDisplaySettings", {});
  if (!response.ok) {
    return null;
  }
  const body: unknown = await response.json();
  return z.object({ result: settingsSchema }).parse(body).result;
});

export const Route = createFileRoute("/admin/stock-display")({
  loader: () => load(),
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Stock display · Admin" }] }),
  component: StockDisplaySettings,
});

function StockDisplaySettings() {
  const current = Route.useLoaderData();
  const router = useRouter();
  const { session } = Route.useRouteContext();
  const [hideOutOfStock, setHideOutOfStock] = useState(current?.hideOutOfStock ?? false);
  const [stockDisplayFormat, setStockDisplayFormat] = useState(
    current?.stockDisplayFormat ?? "always",
  );
  const [lowStockThreshold, setLowStockThreshold] = useState(current?.lowStockThreshold ?? 2);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const canManage =
    hasPermission(session, "content.write") &&
    !session.agent &&
    !session.scope?.apiKeyId &&
    !session.scope?.collections;

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!current || !canManage) {
      return;
    }
    setBusy(true);
    setMessage("Saving stock display settings.");
    try {
      await checkoutCommand(
        "tancommerceSaveStockDisplaySettings",
        {
          hideOutOfStock,
          stockDisplayFormat,
          lowStockThreshold,
          expectedRevision: current.revision,
        },
        settingsSchema,
      );
      setMessage("Stock display settings saved.");
      await router.invalidate();
    } catch {
      setMessage(
        "Stock display settings were not saved. Reload to check the current revision and access.",
      );
    } finally {
      setBusy(false);
    }
  }

  const content = (
    <div className="cms-commerce-admin">
      <h1>Stock display</h1>
      {current ? (
        <>
          <p>
            Store-wide stock visibility and quantity display, revision {current.revision}. Product
            quantities are only included in the public catalog response when the selected format
            allows them.
          </p>
          <form onSubmit={(event) => void save(event)}>
            <label className="cms-commerce-check" htmlFor="hide-out-of-stock-items">
              <input
                id="hide-out-of-stock-items"
                type="checkbox"
                checked={hideOutOfStock}
                disabled={!canManage || busy}
                onChange={(event) => setHideOutOfStock(event.currentTarget.checked)}
              />
              Hide out-of-stock products from shop, category, tag, and search results
            </label>
            <label className="grid gap-2 text-sm font-medium" htmlFor="stock-display-format">
              Stock display format
              <select
                id="stock-display-format"
                value={stockDisplayFormat}
                disabled={!canManage || busy}
                onChange={(event) =>
                  setStockDisplayFormat(
                    z.enum(["always", "low_amount", "no_amount"]).parse(event.currentTarget.value),
                  )
                }
                className="min-h-10 max-w-sm rounded-md border border-input bg-background px-3 py-2 text-foreground"
              >
                <option value="always">Always show available quantity</option>
                <option value="low_amount">Show quantity only when low</option>
                <option value="no_amount">Never show available quantity</option>
              </select>
            </label>
            <label className="grid gap-2 text-sm font-medium" htmlFor="low-stock-threshold">
              Low-stock display threshold
              <input
                id="low-stock-threshold"
                type="number"
                min={0}
                step={1}
                value={lowStockThreshold}
                disabled={!canManage || busy || stockDisplayFormat !== "low_amount"}
                onChange={(event) => setLowStockThreshold(Number(event.currentTarget.value))}
                className="min-h-10 w-32 rounded-md border border-input bg-background px-3 py-2 text-foreground"
              />
            </label>
            <p role="status" aria-live="polite">
              {message}
            </p>
            <button type="submit" disabled={!canManage || busy}>
              {busy ? "Saving…" : "Save stock display settings"}
            </button>
          </form>
        </>
      ) : (
        <p role="status">Stock display settings require an authenticated CMS staff session.</p>
      )}
    </div>
  );

  return hasPermission(session, "content.read") ? (
    <AdminShell>{content}</AdminShell>
  ) : (
    <main>{content}</main>
  );
}
