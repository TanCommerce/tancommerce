import { adminPath, hasPermission } from "@tanstack/cms-core";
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
  enabled: z.boolean(),
  lowStockThreshold: z.number().int().positive().safe(),
  noStockEnabled: z.boolean(),
  outOfStockThreshold: z.number().int().nonnegative().safe(),
  backorderEnabled: z.boolean(),
  recipients: z.array(z.email().max(254)).max(10),
  revision: z.number().int().nonnegative(),
  mailConfigured: z.boolean(),
});

const load = createServerFn({ method: "GET" }).handler(async () => {
  const response = await cmsCheckoutRequest(getRequest(), "tancommerceGetStockAlertSettings", {});
  if (!response.ok) {
    return null;
  }
  const body: unknown = await response.json();
  return z.object({ result: settingsSchema }).parse(body).result;
});

export const Route = createFileRoute("/admin/stock-alerts")({
  loader: () => load(),
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Stock alerts · Admin" }] }),
  component: StockAlertSettings,
});

function StockAlertSettings() {
  const current = Route.useLoaderData();
  const router = useRouter();
  const { session } = Route.useRouteContext();
  const [enabled, setEnabled] = useState(current?.enabled ?? false);
  const [lowStockThreshold, setLowStockThreshold] = useState(current?.lowStockThreshold ?? 2);
  const [noStockEnabled, setNoStockEnabled] = useState(current?.noStockEnabled ?? false);
  const [outOfStockThreshold, setOutOfStockThreshold] = useState(current?.outOfStockThreshold ?? 0);
  const [backorderEnabled, setBackorderEnabled] = useState(current?.backorderEnabled ?? true);
  const [recipients, setRecipients] = useState(current?.recipients.join(", ") ?? "");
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
    setMessage("Saving stock alert settings.");
    try {
      const normalizedRecipients = recipients
        .split(",")
        .map((email) => email.trim().toLowerCase())
        .filter(Boolean);
      await checkoutCommand(
        "tancommerceSaveStockAlertSettings",
        {
          enabled,
          lowStockThreshold,
          noStockEnabled,
          outOfStockThreshold,
          backorderEnabled,
          recipients: normalizedRecipients,
          expectedRevision: current.revision,
        },
        settingsSchema,
      );
      setMessage("Stock alert settings saved.");
      await router.invalidate();
    } catch {
      setMessage(
        "Stock alert settings were not saved. Check recipients and reload the current revision.",
      );
    } finally {
      setBusy(false);
    }
  }

  const content = (
    <div className="cms-commerce-admin">
      <h1>Stock alerts</h1>
      <p>
        <a href={adminPath("/stock-report")}>Open the stock report</a>
      </p>
      {current ? (
        <>
          <p>
            Send private merchant emails for tracked low-stock and out-of-stock thresholds and when
            an order creates a backorder. Alerts are queued and retried through the host mail
            adapter.
          </p>
          {!current.mailConfigured ? (
            <p role="status">
              No host mail adapter is configured. Alerts will remain queued until one is available.
            </p>
          ) : null}
          <form onSubmit={(event) => void save(event)}>
            <label className="cms-commerce-check" htmlFor="stock-alerts-enabled">
              <input
                id="stock-alerts-enabled"
                type="checkbox"
                checked={enabled}
                disabled={!canManage || busy}
                onChange={(event) => setEnabled(event.currentTarget.checked)}
              />
              Enable low-stock email alerts
            </label>
            <label className="cms-commerce-check" htmlFor="stock-alerts-no-stock-enabled">
              <input
                id="stock-alerts-no-stock-enabled"
                type="checkbox"
                checked={noStockEnabled}
                disabled={!canManage || busy}
                onChange={(event) => setNoStockEnabled(event.currentTarget.checked)}
              />
              Enable out-of-stock email alerts
            </label>
            <label className="cms-commerce-check" htmlFor="stock-alerts-backorder-enabled">
              <input
                id="stock-alerts-backorder-enabled"
                type="checkbox"
                checked={backorderEnabled}
                disabled={!canManage || busy}
                onChange={(event) => setBackorderEnabled(event.currentTarget.checked)}
              />
              Enable backorder email alerts
            </label>
            <label className="grid gap-2 text-sm font-medium" htmlFor="stock-alert-threshold">
              Low-stock threshold
              <input
                id="stock-alert-threshold"
                type="number"
                min={1}
                step={1}
                value={lowStockThreshold}
                disabled={!canManage || busy}
                onChange={(event) => setLowStockThreshold(Number(event.currentTarget.value))}
                className="min-h-10 w-32 rounded-md border border-input bg-background px-3 py-2 text-foreground"
              />
            </label>
            <label
              className="grid gap-2 text-sm font-medium"
              htmlFor="stock-alert-out-of-stock-threshold"
            >
              Out-of-stock threshold
              <input
                id="stock-alert-out-of-stock-threshold"
                type="number"
                min={0}
                step={1}
                value={outOfStockThreshold}
                disabled={!canManage || busy}
                onChange={(event) => setOutOfStockThreshold(Number(event.currentTarget.value))}
                className="min-h-10 w-32 rounded-md border border-input bg-background px-3 py-2 text-foreground"
              />
              <span>
                Tracked variants at or below this threshold are unavailable to shoppers. The email
                notice is controlled separately above. Untracked variants use their explicit stock
                status.
              </span>
            </label>
            <label className="grid gap-2 text-sm font-medium" htmlFor="stock-alert-recipients">
              Merchant email recipients
              <input
                id="stock-alert-recipients"
                type="text"
                inputMode="email"
                autoComplete="off"
                value={recipients}
                disabled={!canManage || busy}
                onChange={(event) => setRecipients(event.currentTarget.value)}
                className="min-h-10 w-full max-w-xl rounded-md border border-input bg-background px-3 py-2 text-foreground"
                aria-describedby="stock-alert-recipients-help"
              />
              <span id="stock-alert-recipients-help">
                Enter up to ten email addresses separated by commas. Addresses are private to CMS
                staff.
              </span>
            </label>
            <p role="status" aria-live="polite">
              {message}
            </p>
            <button type="submit" disabled={!canManage || busy}>
              {busy ? "Saving…" : "Save stock alert settings"}
            </button>
          </form>
        </>
      ) : (
        <p role="status">Stock alert settings require an authenticated CMS staff session.</p>
      )}
    </div>
  );

  return hasPermission(session, "content.read") ? (
    <AdminShell>{content}</AdminShell>
  ) : (
    <main>{content}</main>
  );
}
