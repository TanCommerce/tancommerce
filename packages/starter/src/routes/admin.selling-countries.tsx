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

const modeSchema = z.enum(["all", "include", "exclude"]);
const settingsSchema = z.object({
  mode: modeSchema,
  countries: z.array(z.string()),
  version: z.string().regex(/^(0|[1-9]\d{0,15})$/),
});
const load = createServerFn({ method: "GET" }).handler(async () => {
  const response = await cmsCheckoutRequest(
    getRequest(),
    "tancommerceGetSellingCountriesSettings",
    {},
  );
  if (!response.ok) {
    return null;
  }
  const body: unknown = await response.json();
  return z.object({ result: settingsSchema }).parse(body).result;
});

export const Route = createFileRoute("/admin/selling-countries")({
  loader: () => load(),
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Selling countries · Admin" }] }),
  component: SellingCountriesSettings,
});

function SellingCountriesSettings() {
  const current = Route.useLoaderData();
  const router = useRouter();
  const { session } = Route.useRouteContext();
  const [mode, setMode] = useState(current?.mode ?? "all");
  const [countries, setCountries] = useState(current?.countries.join(", ") ?? "");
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
    if (!version || !canManage) {
      return;
    }
    const codes =
      mode === "all" ? [] : countries.split(",").map((code) => code.trim().toUpperCase());
    if (
      mode !== "all" &&
      (codes.some((code) => !/^[A-Z]{2}$/.test(code)) || new Set(codes).size !== codes.length)
    ) {
      setMessage("Enter unique two-letter country codes separated by commas.");
      return;
    }
    setBusy(true);
    try {
      const saved = await checkoutCommand(
        "tancommerceSaveSellingCountriesSettings",
        {
          policy: { mode, countries: codes },
          expectedVersion: version,
        },
        settingsSchema,
      );
      setMode(saved.mode);
      setCountries(saved.countries.join(", "));
      setVersion(saved.version);
      setMessage("Selling countries saved.");
      await router.invalidate();
    } catch {
      setMessage(
        "Selling countries were not saved. Check the country codes and reload to verify the current revision.",
      );
    } finally {
      setBusy(false);
    }
  }

  const content = (
    <div className="cms-commerce-admin">
      <h1>Selling countries</h1>
      <p>
        Restrict checkout by the shopper&apos;s billing country. Shipping zones are configured
        separately.
      </p>
      {current && canRead ? (
        <form onSubmit={(event) => void save(event)}>
          <label htmlFor="selling-mode">Selling policy</label>
          <select
            id="selling-mode"
            value={mode}
            disabled={!canManage || busy}
            onChange={(event) => setMode(modeSchema.parse(event.currentTarget.value))}
            className="min-h-10 rounded-md border border-input bg-background px-3 py-2 text-foreground"
          >
            <option value="all">Sell to all countries</option>
            <option value="include">Sell to specific countries</option>
            <option value="exclude">Sell to all except specified countries</option>
          </select>
          {mode !== "all" && (
            <>
              <label htmlFor="selling-country-codes">Country codes</label>
              <input
                id="selling-country-codes"
                value={countries}
                disabled={!canManage || busy}
                onChange={(event) => setCountries(event.currentTarget.value)}
                placeholder="US, CA"
                className="min-h-10 rounded-md border border-input bg-background px-3 py-2 text-foreground"
              />
            </>
          )}
          <p role="status" aria-live="polite">
            {message}
          </p>
          <button type="submit" disabled={!canManage || busy}>
            {busy ? "Saving…" : "Save selling countries"}
          </button>
        </form>
      ) : (
        <p role="status">Selling country settings require an authenticated CMS staff session.</p>
      )}
    </div>
  );
  return canRead ? <AdminShell>{content}</AdminShell> : <main>{content}</main>;
}
