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

const period = z
  .object({ amount: z.int().min(1).max(1000), unit: z.enum(["days", "weeks", "months", "years"]) })
  .nullable();
const policySchema = z.object({
  pending: period,
  failed: period,
  cancelled: period,
  refunded: period,
  fulfilled: period,
  removePersonalDataOnRequest: z.boolean(),
});
const settingsSchema = z.object({
  policy: policySchema,
  version: z.string().regex(/^(0|[1-9]\d{0,15})$/),
});
type Policy = z.infer<typeof policySchema>;
const fields = ["pending", "failed", "cancelled", "refunded", "fulfilled"] as const;
const units = ["days", "weeks", "months", "years"] as const;

const load = createServerFn({ method: "GET" }).handler(async () => {
  const response = await cmsCheckoutRequest(
    getRequest(),
    "tancommerceGetOrderRetentionSettings",
    {},
  );
  if (!response.ok) {
    return null;
  }
  const body: unknown = await response.json();
  return z.object({ result: settingsSchema }).parse(body).result;
});

export const Route = createFileRoute("/admin/order-retention")({
  loader: () => load(),
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Order retention · Admin" }] }),
  component: OrderRetention,
});

function OrderRetention() {
  const current = Route.useLoaderData();
  const { session } = Route.useRouteContext();
  const router = useRouter();
  const staff =
    (session.isAdmin || session.role === "editor") &&
    !session.agent &&
    !session.scope?.apiKeyId &&
    !session.scope?.collections;
  const canRead = staff && hasPermission(session, "content.read");
  const canWrite = staff && hasPermission(session, "content.write");
  const [policy, setPolicy] = useState<Policy | undefined>(current?.policy);
  const [version, setVersion] = useState(current?.version);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canWrite || !policy || !version) {
      return;
    }
    setBusy(true);
    try {
      const saved = await checkoutCommand(
        "tancommerceSaveOrderRetentionSettings",
        { policy, expectedVersion: version },
        settingsSchema,
      );
      setPolicy(saved.policy);
      setVersion(saved.version);
      setMessage("Order retention preferences saved.");
      await router.invalidate();
    } catch {
      setMessage("Settings could not be saved. Reload to check access and the current revision.");
    } finally {
      setBusy(false);
    }
  }
  const content = (
    <div className="cms-commerce-admin">
      <h1>Order retention</h1>
      <p>
        Blank periods retain data indefinitely. The host must configure and verify a retention
        worker before cleanup occurs.
      </p>
      {canRead && policy ? (
        <form onSubmit={(event) => void save(event)}>
          {fields.map((field) => (
            <fieldset key={field} disabled={!canWrite || busy}>
              <legend>{field} orders</legend>
              <label htmlFor={field + "-amount"}>Period</label>
              <input
                id={field + "-amount"}
                type="number"
                min={1}
                max={1000}
                value={policy[field]?.amount ?? ""}
                onChange={(event) => {
                  const value = event.currentTarget.value;
                  setPolicy({
                    ...policy,
                    [field]:
                      value === ""
                        ? null
                        : { amount: Number(value), unit: policy[field]?.unit ?? "days" },
                  });
                }}
              />
              <label htmlFor={field + "-unit"}>Unit</label>
              <select
                id={field + "-unit"}
                value={policy[field]?.unit ?? "days"}
                disabled={!policy[field]}
                onChange={(event) => {
                  const unit = z.enum(units).parse(event.currentTarget.value);
                  const value = policy[field];
                  if (value) {
                    setPolicy({ ...policy, [field]: { ...value, unit } });
                  }
                }}
              >
                {units.map((unit) => (
                  <option key={unit} value={unit}>
                    {unit}
                  </option>
                ))}
              </select>
            </fieldset>
          ))}
          <label>
            <input
              type="checkbox"
              checked={policy.removePersonalDataOnRequest}
              disabled={!canWrite || busy}
              onChange={(event) =>
                setPolicy({ ...policy, removePersonalDataOnRequest: event.currentTarget.checked })
              }
            />
            Remove personal data from orders on verified erasure requests
          </label>
          <p role="status" aria-live="polite">
            {message}
          </p>
          <button type="submit" disabled={!canWrite || busy}>
            {busy ? "Saving…" : "Save retention preferences"}
          </button>
        </form>
      ) : (
        <p role="status">Order retention settings require an authenticated CMS staff session.</p>
      )}
    </div>
  );
  return canRead ? <AdminShell>{content}</AdminShell> : <main>{content}</main>;
}
