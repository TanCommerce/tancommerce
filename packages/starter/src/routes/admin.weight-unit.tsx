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

const unit = z.enum(["kg", "g", "lbs", "oz"]);
const settings = z.object({ unit, version: z.string().regex(/^(0|[1-9]\d{0,15})$/) });
const load = createServerFn({ method: "GET" }).handler(async () => {
  const response = await cmsCheckoutRequest(getRequest(), "tancommerceGetWeightUnitSettings", {});
  if (!response.ok) {
    return null;
  }
  const body: unknown = await response.json();
  return z.object({ result: settings }).parse(body).result;
});

export const Route = createFileRoute("/admin/weight-unit")({
  loader: () => load(),
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Weight unit · Admin" }] }),
  component: WeightUnit,
});

function WeightUnit() {
  const current = Route.useLoaderData();
  const router = useRouter();
  const { session } = Route.useRouteContext();
  const [selected, setSelected] = useState(current?.unit ?? "lbs");
  const [version, setVersion] = useState(current?.version);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const staff =
    (session.isAdmin || session.role === "editor") &&
    !session.agent &&
    !session.scope?.apiKeyId &&
    !session.scope?.collections;
  const canRead = staff && hasPermission(session, "content.read");
  const canWrite = staff && hasPermission(session, "content.write");

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canWrite || !version) {
      return;
    }
    setBusy(true);
    try {
      const saved = await checkoutCommand(
        "tancommerceSaveWeightUnitSettings",
        { unit: selected, expectedVersion: version },
        settings,
      );
      setVersion(saved.version);
      setSelected(saved.unit);
      setMessage("Weight unit saved.");
      await router.invalidate();
    } catch {
      setMessage("The unit could not be saved. Reload to check the current revision.");
    } finally {
      setBusy(false);
    }
  }

  const content = (
    <div className="cms-commerce-admin">
      <h1>Product weight unit</h1>
      <p>Changing the unit reinterprets existing measurements. Update product weights as needed.</p>
      {canRead && current ? (
        <form onSubmit={(event) => void save(event)}>
          <label htmlFor="weight-unit">Unit</label>
          <select
            id="weight-unit"
            value={selected}
            disabled={!canWrite || busy}
            onChange={(event) => setSelected(unit.parse(event.currentTarget.value))}
            className="min-h-10 rounded-md border border-input bg-background px-3 py-2 text-foreground"
          >
            <option value="kg">Kilograms</option>
            <option value="g">Grams</option>
            <option value="lbs">Pounds</option>
            <option value="oz">Ounces</option>
          </select>
          <p role="status" aria-live="polite">
            {message}
          </p>
          <button type="submit" disabled={!canWrite || busy}>
            {busy ? "Saving…" : "Save weight unit"}
          </button>
        </form>
      ) : (
        <p role="status">Weight settings require an authenticated CMS staff session.</p>
      )}
    </div>
  );
  return canRead ? <AdminShell>{content}</AdminShell> : <main>{content}</main>;
}
