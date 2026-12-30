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

const policy = z.object({
  marketplaceId: z.string(),
  defaultCommissionBps: z.number().int().min(0).max(10_000),
  defaultVendorFixedCommission: z
    .object({ currency: z.string().regex(/^[A-Z]{3}$/), amount: z.int().nonnegative() })
    .optional(),
  feeBearer: z.enum(["platform", "seller", "customer"]),
  routing: z.enum(["payment", "fulfillment"]),
  revision: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
  updatedBy: z.string(),
});
const feeBearerSchema = z.enum(["platform", "seller", "customer"]);
const routingSchema = z.enum(["payment", "fulfillment"]);

const load = createServerFn({ method: "GET" }).handler(async () => {
  const response = await cmsCheckoutRequest(getRequest(), "tancommerceGetMarketplacePolicy", {});
  if (!response.ok) {
    return null;
  }
  const body: unknown = await response.json();
  return z.object({ result: policy }).parse(body).result;
});

export const Route = createFileRoute("/admin/marketplace-policy")({
  loader: () => load(),
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Marketplace policy · Admin" }] }),
  component: MarketplacePolicy,
});

function MarketplacePolicy() {
  const current = Route.useLoaderData();
  const router = useRouter();
  const { session } = Route.useRouteContext();
  const [commission, setCommission] = useState(current?.defaultCommissionBps ?? 0);
  const [commissionMode, setCommissionMode] = useState(
    current?.defaultVendorFixedCommission ? "fixed" : "percentage",
  );
  const [fixedCurrency, setFixedCurrency] = useState(
    current?.defaultVendorFixedCommission?.currency ?? "",
  );
  const [fixedAmount, setFixedAmount] = useState(
    current?.defaultVendorFixedCommission?.amount ?? 0,
  );
  const [feeBearer, setFeeBearer] = useState(current?.feeBearer ?? "platform");
  const [routing, setRouting] = useState(current?.routing ?? "payment");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!current) {
      return;
    }
    setBusy(true);
    setMessage("Saving marketplace policy.");
    try {
      await checkoutCommand(
        "tancommerceSetMarketplacePolicy",
        {
          expectedRevision: current.revision,
          defaultCommissionBps: commission,
          defaultVendorFixedCommission:
            commissionMode === "fixed" ? { currency: fixedCurrency, amount: fixedAmount } : null,
          feeBearer,
          routing,
        },
        policy,
      );
      setMessage("Marketplace policy saved.");
      await router.invalidate();
    } catch {
      setMessage("The policy was not saved. Reload to check the current revision and access.");
    } finally {
      setBusy(false);
    }
  }

  const content = (
    <div className="cms-commerce-admin">
      <h1>Marketplace policy</h1>
      {current ? (
        <>
          <p>Revision {current.revision}. Changes apply to new quotes and do not rewrite orders.</p>
          <form onSubmit={(event) => void save(event)}>
            <label htmlFor="commission-mode">Default commission type</label>
            <select
              id="commission-mode"
              value={commissionMode}
              onChange={(event) => setCommissionMode(event.currentTarget.value)}
            >
              <option value="percentage">Platform percentage</option>
              <option value="fixed">Fixed vendor earnings per unit</option>
            </select>
            {commissionMode === "percentage" ? (
              <>
                <label htmlFor="default-commission">Platform commission (basis points)</label>
                <input
                  id="default-commission"
                  type="number"
                  min={0}
                  max={10_000}
                  step={1}
                  required
                  value={commission}
                  onChange={(event) => setCommission(Number(event.currentTarget.value))}
                />
              </>
            ) : (
              <>
                <label htmlFor="fixed-currency">Currency code</label>
                <input
                  id="fixed-currency"
                  required
                  pattern="[A-Z]{3}"
                  maxLength={3}
                  value={fixedCurrency}
                  onChange={(event) => setFixedCurrency(event.currentTarget.value.toUpperCase())}
                />
                <label htmlFor="fixed-amount">Vendor earnings per unit (minor units)</label>
                <input
                  id="fixed-amount"
                  type="number"
                  min={0}
                  step={1}
                  required
                  value={fixedAmount}
                  onChange={(event) => setFixedAmount(Number(event.currentTarget.value))}
                />
              </>
            )}
            <label htmlFor="fee-bearer">Provider fee bearer</label>
            <select
              id="fee-bearer"
              value={feeBearer}
              onChange={(event) => {
                const value = feeBearerSchema.safeParse(event.currentTarget.value);
                if (value.success) {
                  setFeeBearer(value.data);
                }
              }}
            >
              <option value="platform">Platform</option>
              <option value="seller">Seller</option>
              <option value="customer">Customer</option>
            </select>
            <label htmlFor="seller-routing">Seller routing time</label>
            <select
              id="seller-routing"
              value={routing}
              onChange={(event) => {
                const value = routingSchema.safeParse(event.currentTarget.value);
                if (value.success) {
                  setRouting(value.data);
                }
              }}
            >
              <option value="payment">At payment</option>
              <option value="fulfillment">After fulfillment</option>
            </select>
            <p role="status" aria-live="polite">
              {message}
            </p>
            <button type="submit" disabled={busy}>
              {busy ? "Saving…" : "Save policy"}
            </button>
          </form>
        </>
      ) : (
        <p role="status">
          Marketplace policy requires an authorized CMS staff session and configured policy
          permissions.
        </p>
      )}
    </div>
  );
  return hasPermission(session, "content.read") ? (
    <AdminShell>{content}</AdminShell>
  ) : (
    <main>{content}</main>
  );
}
