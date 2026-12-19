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
  holdStockMinutes: z.number().int().positive().safe(),
  revision: z.number().int().nonnegative(),
});

const load = createServerFn({ method: "GET" }).handler(async () => {
  const response = await cmsCheckoutRequest(getRequest(), "tancommerceGetStockHoldSettings", {});
  if (!response.ok) {
    return null;
  }
  const body: unknown = await response.json();
  return z.object({ result: settingsSchema }).parse(body).result;
});

export const Route = createFileRoute("/admin/stock-hold")({
  loader: () => load(),
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Stock hold · Admin" }] }),
  component: StockHoldSettings,
});

function StockHoldSettings() {
  const current = Route.useLoaderData();
  const router = useRouter();
  const { session } = Route.useRouteContext();
  const [holdStockMinutes, setHoldStockMinutes] = useState(current?.holdStockMinutes ?? 60);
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
    setMessage("Saving stock hold settings.");
    try {
      await checkoutCommand(
        "tancommerceSaveStockHoldSettings",
        { holdStockMinutes, expectedRevision: current.revision },
        settingsSchema,
      );
      setMessage("Stock hold settings saved.");
      await router.invalidate();
    } catch {
      setMessage("Stock hold settings were not saved. Reload and check the current revision.");
    } finally {
      setBusy(false);
    }
  }

  const content = (
    <div className="cms-commerce-admin">
      <h1>Stock hold</h1>
      {current ? (
        <>
          <p>
            Reserve tracked inventory for each confirmed, unpaid checkout for the configured number
            of minutes. New holds use this setting. Existing holds keep their recorded expiry.
          </p>
          <p>
            A verified provider payment can arrive after the hold expires. TanCommerce records that
            payment and creates a fulfillment exception when the inventory has been claimed by
            another checkout.
          </p>
          <p>
            This checkout requires a positive hold duration to prevent overselling. WooCommerce’s
            disabled or zero-minute hold setting is unsupported. Stripe session expiry and external
            provider payment windows are separate from this inventory hold.
          </p>
          <form onSubmit={(event) => void save(event)}>
            <label className="grid gap-2 text-sm font-medium" htmlFor="stock-hold-minutes">
              Hold stock for unpaid checkouts
              <input
                id="stock-hold-minutes"
                type="number"
                min={1}
                step={1}
                value={holdStockMinutes}
                disabled={!canManage || busy}
                onChange={(event) => setHoldStockMinutes(Number(event.currentTarget.value))}
                className="min-h-10 w-32 rounded-md border border-input bg-background px-3 py-2 text-foreground"
                aria-describedby="stock-hold-minutes-help"
              />
              <span id="stock-hold-minutes-help">
                Enter a positive whole number of minutes. The default is 60 minutes.
              </span>
            </label>
            <p role="status" aria-live="polite">
              {message}
            </p>
            <button type="submit" disabled={!canManage || busy}>
              {busy ? "Saving…" : "Save stock hold settings"}
            </button>
          </form>
        </>
      ) : (
        <p role="status">Stock hold settings require an authenticated CMS staff session.</p>
      )}
    </div>
  );

  return hasPermission(session, "content.read") ? (
    <AdminShell>{content}</AdminShell>
  ) : (
    <main>{content}</main>
  );
}
