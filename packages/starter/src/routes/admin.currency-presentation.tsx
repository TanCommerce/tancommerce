import { hasPermission } from "@tanstack/cms-core";
import { AdminShell } from "@tanstack/cms-ui-react/primitives";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { useState } from "react";
import type { FormEvent } from "react";
import {
  currencyPresentationSchema,
  defaultCurrencyPresentation,
  formatPresentedMoney,
} from "tancommerce/money";
import { z } from "zod";
import { checkoutCommand, privateHeaders } from "../checkout-client.ts";
import { cmsCheckoutRequest } from "../checkout-host.ts";
import "../admin-commerce.css";

const settingsSchema = z.object({
  settings: currencyPresentationSchema,
  version: z.string().regex(/^(0|[1-9]\d{0,15})$/),
});
const load = createServerFn({ method: "GET" }).handler(async () => {
  const response = await cmsCheckoutRequest(
    getRequest(),
    "tancommerceGetCurrencyPresentationSettings",
    {},
  );
  if (!response.ok) {
    return null;
  }
  const body: unknown = await response.json();
  return z.object({ result: settingsSchema }).parse(body).result;
});

export const Route = createFileRoute("/admin/currency-presentation")({
  loader: () => load(),
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Currency presentation · Admin" }] }),
  component: CurrencyPresentationSettings,
});

function CurrencyPresentationSettings() {
  const current = Route.useLoaderData();
  const router = useRouter();
  const { session } = Route.useRouteContext();
  const [settings, setSettings] = useState(current?.settings ?? defaultCurrencyPresentation);
  const [version, setVersion] = useState(current?.version);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const staff =
    (session.isAdmin || session.role === "editor") &&
    !session.agent &&
    !session.scope?.apiKeyId &&
    !session.scope?.collections;
  const canRead = staff && hasPermission(session, "content.read");
  const canManage = staff && hasPermission(session, "content.write");
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!version || !canManage || !currencyPresentationSchema.safeParse(settings).success) {
      return;
    }
    setBusy(true);
    try {
      const saved = await checkoutCommand(
        "tancommerceSaveCurrencyPresentationSettings",
        { settings, expectedVersion: version },
        settingsSchema,
      );
      setVersion(saved.version);
      setSettings(saved.settings);
      setMessage("Currency presentation saved.");
      await router.invalidate();
    } catch {
      setMessage("Settings were not saved. Reload to check the current revision and access.");
    } finally {
      setBusy(false);
    }
  }
  const valid = currencyPresentationSchema.safeParse(settings).success;
  const content = (
    <div className="cms-commerce-admin">
      <h1>Currency presentation</h1>
      <p>
        Change storefront display formatting. Product and payment currencies and amounts remain
        unchanged.
      </p>
      {current && canRead ? (
        <form onSubmit={(event) => void save(event)}>
          <label htmlFor="currency-position">Currency position</label>
          <select
            id="currency-position"
            value={settings.position}
            disabled={!canManage || busy}
            onChange={(event) => {
              const result = currencyPresentationSchema.safeParse({
                ...settings,
                position: event.currentTarget.value,
              });
              if (result.success) {
                setSettings(result.data);
              }
            }}
          >
            <option value="left">Left</option>
            <option value="right">Right</option>
            <option value="left_space">Left with space</option>
            <option value="right_space">Right with space</option>
          </select>
          <label htmlFor="currency-decimal">Decimal separator</label>
          <select
            id="currency-decimal"
            value={settings.decimalSeparator}
            disabled={!canManage || busy}
            onChange={(event) =>
              setSettings({
                ...settings,
                decimalSeparator: event.currentTarget.value === "," ? "," : ".",
              })
            }
          >
            <option value=".">Period</option>
            <option value=",">Comma</option>
          </select>
          <label htmlFor="currency-group">Thousands separator</label>
          <select
            id="currency-group"
            value={settings.groupSeparator}
            disabled={!canManage || busy}
            onChange={(event) => {
              const result = currencyPresentationSchema.safeParse({
                ...settings,
                groupSeparator: event.currentTarget.value,
              });
              if (result.success) {
                setSettings(result.data);
              }
            }}
          >
            <option value=",">Comma</option>
            <option value=".">Period</option>
            <option value=" ">Space</option>
            <option value="">None</option>
          </select>
          <label htmlFor="currency-digits">Minimum decimal places</label>
          <select
            id="currency-digits"
            value={settings.fractionDigits}
            disabled={!canManage || busy}
            onChange={(event) =>
              setSettings({ ...settings, fractionDigits: Number(event.currentTarget.value) })
            }
          >
            {[0, 1, 2, 3, 4].map((digits) => (
              <option key={digits} value={digits}>
                {digits}
              </option>
            ))}
          </select>
          <p>
            Preview for USD 1,234.56{" "}
            {valid
              ? formatPresentedMoney({ currency: "USD", amount: 123_456 }, settings)
              : "Choose different separators."}
          </p>
          <p role="status" aria-live="polite">
            {message}
          </p>
          <button type="submit" disabled={!canManage || busy || !valid}>
            Save currency presentation
          </button>
        </form>
      ) : (
        <p role="status">Currency settings require an authenticated CMS staff session.</p>
      )}
    </div>
  );
  return canRead ? <AdminShell>{content}</AdminShell> : <main>{content}</main>;
}
