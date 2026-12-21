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

const weekStartsOnSchema = z.union([
  z.literal(0),
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
  z.literal(5),
  z.literal(6),
]);
const settingsSchema = z.object({
  weekStartsOn: weekStartsOnSchema,
  version: z.string().regex(/^(0|[1-9]\d{0,15})$/),
});
const weekDays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const load = createServerFn({ method: "GET" }).handler(async () => {
  const response = await cmsCheckoutRequest(
    getRequest(),
    "tancommerceGetStoreCalendarSettings",
    {},
  );
  if (!response.ok) {
    return null;
  }
  const body: unknown = await response.json();
  return z.object({ result: settingsSchema }).parse(body).result;
});

export const Route = createFileRoute("/admin/store-calendar")({
  loader: () => load(),
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Store calendar · Admin" }] }),
  component: StoreCalendarSettings,
});

function StoreCalendarSettings() {
  const current = Route.useLoaderData();
  const router = useRouter();
  const { session } = Route.useRouteContext();
  const [weekStartsOn, setWeekStartsOn] = useState(current?.weekStartsOn ?? 1);
  const [version, setVersion] = useState(current?.version);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const staffRole = session.isAdmin || session.role === "editor";
  const safeSession = !session.agent && !session.scope?.apiKeyId && !session.scope?.collections;
  const canRead = staffRole && safeSession && hasPermission(session, "content.read");
  const canManage = staffRole && safeSession && hasPermission(session, "content.write");

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!current || !version || !canManage) {
      return;
    }
    setBusy(true);
    setMessage("Saving store calendar settings.");
    try {
      const saved = await checkoutCommand(
        "tancommerceSaveStoreCalendarSettings",
        { weekStartsOn, expectedVersion: version },
        settingsSchema,
      );
      setVersion(saved.version);
      setMessage("Store calendar settings saved.");
      await router.invalidate();
    } catch {
      setMessage(
        "Store calendar settings were not saved. Reload to check the current revision and access.",
      );
    } finally {
      setBusy(false);
    }
  }

  const content = (
    <div className="cms-commerce-admin">
      <h1>Store calendar</h1>
      <p>
        Choose which day starts a reporting week. TanCommerce uses this setting for weekly category
        sales chart buckets. Older stores default to Monday.
      </p>
      {current && canRead ? (
        <form onSubmit={(event) => void save(event)}>
          <label htmlFor="store-week-start">Week starts on</label>
          <select
            id="store-week-start"
            value={weekStartsOn}
            disabled={!canManage || busy}
            onChange={(event) => {
              const parsed = weekStartsOnSchema.safeParse(Number(event.currentTarget.value));
              if (parsed.success) {
                setWeekStartsOn(parsed.data);
              }
            }}
            className="min-h-10 rounded-md border border-input bg-background px-3 py-2 text-foreground"
          >
            {weekDays.map((day, index) => (
              <option key={day} value={index}>
                {day}
              </option>
            ))}
          </select>
          <p role="status" aria-live="polite">
            {message}
          </p>
          <button type="submit" disabled={!canManage || busy}>
            {busy ? "Saving…" : "Save calendar settings"}
          </button>
        </form>
      ) : (
        <p role="status">Store calendar settings require an authenticated CMS staff session.</p>
      )}
    </div>
  );

  return canRead ? <AdminShell>{content}</AdminShell> : <main>{content}</main>;
}
