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

const taxAddressSchema = z
  .object({
    country: z.string().regex(/^[A-Z]{2}$/),
    region: z.string().optional(),
    postcode: z.string().optional(),
    city: z.string().optional(),
  })
  .strict();
const taxSettingsSchema = z.object({
  enabled: z.boolean(),
  calculationBasedOn: z.enum(["shipping", "billing", "base"]),
  shopTaxAddress: taxAddressSchema.nullable(),
  priceBasis: z.enum(["exclusive", "inclusive"]),
  rounding: z.enum(["line", "subtotal"]),
  taxDisplayShop: z.enum(["inclusive", "exclusive"]),
  taxDisplayCart: z.enum(["inclusive", "exclusive"]),
  taxTotalDisplay: z.enum(["single", "itemized"]),
  priceDisplaySuffix: z.string().max(256),
  version: z.string().min(1),
  checkoutReady: z.boolean(),
});
const calculationBasedOnSchema = z.enum(["shipping", "billing", "base"]);
const priceBasisSchema = z.enum(["exclusive", "inclusive"]);
const roundingSchema = z.enum(["line", "subtotal"]);
const taxPriceDisplaySchema = z.enum(["inclusive", "exclusive"]);
const taxTotalDisplaySchema = z.enum(["single", "itemized"]);

const load = createServerFn({ method: "GET" }).handler(async () => {
  const response = await cmsCheckoutRequest(getRequest(), "tancommerceGetTaxSettings", {});
  if (!response.ok) {
    return null;
  }
  const body: unknown = await response.json();
  return z.object({ result: taxSettingsSchema }).parse(body).result;
});

export const Route = createFileRoute("/admin/tax-settings")({
  loader: () => load(),
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Tax settings · Admin" }] }),
  component: TaxSettings,
});

function TaxSettings() {
  const current = Route.useLoaderData();
  const router = useRouter();
  const { session } = Route.useRouteContext();
  const [enabled, setEnabled] = useState(current?.enabled ?? true);
  const [calculationBasedOn, setCalculationBasedOn] = useState(
    current?.calculationBasedOn ?? "shipping",
  );
  const [country, setCountry] = useState(current?.shopTaxAddress?.country ?? "");
  const [region, setRegion] = useState(current?.shopTaxAddress?.region ?? "");
  const [postcode, setPostcode] = useState(current?.shopTaxAddress?.postcode ?? "");
  const [city, setCity] = useState(current?.shopTaxAddress?.city ?? "");
  const [priceBasis, setPriceBasis] = useState(current?.priceBasis ?? "exclusive");
  const [rounding, setRounding] = useState(current?.rounding ?? "line");
  const [taxDisplayShop, setTaxDisplayShop] = useState(current?.taxDisplayShop ?? "exclusive");
  const [taxDisplayCart, setTaxDisplayCart] = useState(current?.taxDisplayCart ?? "exclusive");
  const [taxTotalDisplay, setTaxTotalDisplay] = useState(current?.taxTotalDisplay ?? "itemized");
  const [priceDisplaySuffix, setPriceDisplaySuffix] = useState(current?.priceDisplaySuffix ?? "");
  const [version, setVersion] = useState(current?.version);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const staffRole = session.isAdmin || session.role === "editor";
  const safeSession = !session.agent && !session.scope?.apiKeyId && !session.scope?.collections;
  const canRead = staffRole && safeSession && hasPermission(session, "content.read");
  const canManage = staffRole && safeSession && hasPermission(session, "content.write");
  const requiresShopTaxAddress = enabled && calculationBasedOn === "base";

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!current || !version || !canManage) {
      return;
    }
    const normalizedCountry = country.trim().toUpperCase();
    if (requiresShopTaxAddress && !/^[A-Z]{2}$/.test(normalizedCountry)) {
      setMessage("Enter a two-letter country code for the store tax address.");
      return;
    }
    setBusy(true);
    setMessage("Saving tax settings.");
    try {
      const saved = await checkoutCommand(
        "tancommerceSaveTaxSettings",
        {
          enabled,
          calculationBasedOn,
          shopTaxAddress: normalizedCountry
            ? {
                country: normalizedCountry,
                ...(region.trim() ? { region: region.trim() } : null),
                ...(postcode.trim() ? { postcode: postcode.trim() } : null),
                ...(city.trim() ? { city: city.trim() } : null),
              }
            : null,
          priceBasis,
          rounding,
          taxDisplayShop,
          taxDisplayCart,
          taxTotalDisplay,
          priceDisplaySuffix,
          expectedVersion: version,
        },
        taxSettingsSchema,
      );
      setVersion(saved.version);
      setMessage("Tax settings saved.");
      await router.invalidate();
    } catch {
      setMessage("Tax settings were not saved. Reload to check the current revision and access.");
    } finally {
      setBusy(false);
    }
  }

  const content = (
    <div className="cms-commerce-admin">
      <h1>Tax settings</h1>
      <p>
        Set how the store uses its saved tax rates and how catalog and checkout prices are shown.
        Tax registrations, legal obligations, rate sourcing, and jurisdiction-specific rules remain
        the merchant’s responsibility and may need host-provided services.
      </p>
      {current && canRead ? (
        <>
          {!current.checkoutReady && (
            <p role="alert">
              Checkout tax is not ready. Enter the store tax address or choose shipping or billing
              as the calculation location before checkout can use this policy.
            </p>
          )}
          <form onSubmit={(event) => void save(event)}>
            <label>
              <input
                type="checkbox"
                checked={enabled}
                disabled={!canManage || busy}
                onChange={(event) => setEnabled(event.currentTarget.checked)}
              />
              Enable tax calculations
            </label>
            <label htmlFor="tax-calculation-based-on">Calculate tax based on</label>
            <select
              id="tax-calculation-based-on"
              value={calculationBasedOn}
              disabled={!canManage || busy}
              onChange={(event) => {
                const parsed = calculationBasedOnSchema.safeParse(event.currentTarget.value);
                if (parsed.success) {
                  setCalculationBasedOn(parsed.data);
                }
              }}
              className="min-h-10 rounded-md border border-input bg-background px-3 py-2 text-foreground"
            >
              <option value="shipping">Customer shipping address</option>
              <option value="billing">Customer billing address</option>
              <option value="base">Store tax address</option>
            </select>

            <fieldset disabled={!canManage || busy || !requiresShopTaxAddress}>
              <legend>Store tax address</legend>
              <p>
                Used when tax is calculated from the store location and for inclusive-price tax
                removal.
              </p>
              <label htmlFor="shop-tax-country">Country code</label>
              <input
                id="shop-tax-country"
                name="country"
                autoComplete="country"
                maxLength={2}
                value={country}
                onChange={(event) => setCountry(event.currentTarget.value.toUpperCase())}
                className="min-h-10 rounded-md border border-input bg-background px-3 py-2 text-foreground"
              />
              <label htmlFor="shop-tax-region">State or region</label>
              <input
                id="shop-tax-region"
                autoComplete="address-level1"
                value={region}
                onChange={(event) => setRegion(event.currentTarget.value)}
                className="min-h-10 rounded-md border border-input bg-background px-3 py-2 text-foreground"
              />
              <label htmlFor="shop-tax-postcode">Postcode</label>
              <input
                id="shop-tax-postcode"
                autoComplete="postal-code"
                value={postcode}
                onChange={(event) => setPostcode(event.currentTarget.value)}
                className="min-h-10 rounded-md border border-input bg-background px-3 py-2 text-foreground"
              />
              <label htmlFor="shop-tax-city">City</label>
              <input
                id="shop-tax-city"
                autoComplete="address-level2"
                value={city}
                onChange={(event) => setCity(event.currentTarget.value)}
                className="min-h-10 rounded-md border border-input bg-background px-3 py-2 text-foreground"
              />
            </fieldset>

            <label htmlFor="tax-price-basis">Catalog prices are entered</label>
            <select
              id="tax-price-basis"
              value={priceBasis}
              disabled={!canManage || busy}
              onChange={(event) => {
                const parsed = priceBasisSchema.safeParse(event.currentTarget.value);
                if (parsed.success) {
                  setPriceBasis(parsed.data);
                }
              }}
              className="min-h-10 rounded-md border border-input bg-background px-3 py-2 text-foreground"
            >
              <option value="exclusive">Excluding tax</option>
              <option value="inclusive">Including tax</option>
            </select>

            <label htmlFor="tax-rounding">Round tax</label>
            <select
              id="tax-rounding"
              value={rounding}
              disabled={!canManage || busy}
              onChange={(event) => {
                const parsed = roundingSchema.safeParse(event.currentTarget.value);
                if (parsed.success) {
                  setRounding(parsed.data);
                }
              }}
              className="min-h-10 rounded-md border border-input bg-background px-3 py-2 text-foreground"
            >
              <option value="line">Per line item</option>
              <option value="subtotal">At subtotal</option>
            </select>

            <label htmlFor="tax-display-shop">Catalog price display</label>
            <select
              id="tax-display-shop"
              value={taxDisplayShop}
              disabled={!canManage || busy}
              onChange={(event) => {
                const parsed = taxPriceDisplaySchema.safeParse(event.currentTarget.value);
                if (parsed.success) {
                  setTaxDisplayShop(parsed.data);
                }
              }}
              className="min-h-10 rounded-md border border-input bg-background px-3 py-2 text-foreground"
            >
              <option value="inclusive">Including tax</option>
              <option value="exclusive">Excluding tax</option>
            </select>

            <label htmlFor="tax-display-cart">Cart and checkout price display</label>
            <select
              id="tax-display-cart"
              value={taxDisplayCart}
              disabled={!canManage || busy}
              onChange={(event) => {
                const parsed = taxPriceDisplaySchema.safeParse(event.currentTarget.value);
                if (parsed.success) {
                  setTaxDisplayCart(parsed.data);
                }
              }}
              className="min-h-10 rounded-md border border-input bg-background px-3 py-2 text-foreground"
            >
              <option value="inclusive">Including tax</option>
              <option value="exclusive">Excluding tax</option>
            </select>

            <label htmlFor="tax-total-display">Tax totals</label>
            <select
              id="tax-total-display"
              value={taxTotalDisplay}
              disabled={!canManage || busy}
              onChange={(event) => {
                const parsed = taxTotalDisplaySchema.safeParse(event.currentTarget.value);
                if (parsed.success) {
                  setTaxTotalDisplay(parsed.data);
                }
              }}
              className="min-h-10 rounded-md border border-input bg-background px-3 py-2 text-foreground"
            >
              <option value="itemized">Show each tax rate</option>
              <option value="single">Show one combined tax total</option>
            </select>

            <label htmlFor="price-display-suffix">Price suffix</label>
            <input
              id="price-display-suffix"
              maxLength={256}
              value={priceDisplaySuffix}
              disabled={!canManage || busy}
              onChange={(event) => setPriceDisplaySuffix(event.currentTarget.value)}
              className="min-h-10 rounded-md border border-input bg-background px-3 py-2 text-foreground"
            />
            <p>
              {
                "Up to 256 characters. Use {price_including_tax} or {price_excluding_tax} for tax prices."
              }
            </p>
            <p role="status" aria-live="polite">
              {message}
            </p>
            <button type="submit" disabled={!canManage || busy}>
              {busy ? "Saving…" : "Save tax settings"}
            </button>
          </form>
        </>
      ) : (
        <p role="status">Tax settings require an authenticated CMS staff session.</p>
      )}
    </div>
  );

  return canRead ? <AdminShell>{content}</AdminShell> : <main>{content}</main>;
}
