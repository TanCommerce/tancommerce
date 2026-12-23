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
  pageSize: z.number().int().min(1).max(100),
  version: z.string().regex(/^(0|[1-9]\d{0,15})$/),
});

const load = createServerFn({ method: "GET" }).handler(async () => {
  const response = await cmsCheckoutRequest(getRequest(), "tancommerceGetStoreCatalogSettings", {});
  if (!response.ok) {
    return null;
  }
  const body: unknown = await response.json();
  return z.object({ result: settingsSchema }).parse(body).result;
});

export const Route = createFileRoute("/admin/store-catalog")({
  loader: () => load(),
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Store catalog · Admin" }] }),
  component: StoreCatalogSettings,
});

function StoreCatalogSettings() {
  const current = Route.useLoaderData();
  const router = useRouter();
  const { session } = Route.useRouteContext();
  const [pageSize, setPageSize] = useState(String(current?.pageSize ?? 12));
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
    const parsed = settingsSchema.shape.pageSize.safeParse(Number(pageSize));
    if (!parsed.success) {
      setMessage("Enter a whole number from 1 to 100.");
      return;
    }
    setBusy(true);
    setMessage("Saving store catalog settings.");
    try {
      const saved = await checkoutCommand(
        "tancommerceSaveStoreCatalogSettings",
        { pageSize: parsed.data, expectedVersion: version },
        settingsSchema,
      );
      setVersion(saved.version);
      setMessage("Store catalog settings saved.");
      await router.invalidate();
    } catch {
      setMessage(
        "Store catalog settings were not saved. Reload to check the current revision and access.",
      );
    } finally {
      setBusy(false);
    }
  }

  const content = (
    <div className="cms-commerce-admin">
      <h1>Store catalog</h1>
      <p>
        Set the default number of products shown per catalog page. Explicit queries can use their
        own page size.
      </p>
      {current && canRead ? (
        <form onSubmit={(event) => void save(event)}>
          <label htmlFor="store-catalog-page-size">Products per page</label>
          <input
            id="store-catalog-page-size"
            type="number"
            min={1}
            max={100}
            step={1}
            required
            value={pageSize}
            disabled={!canManage || busy}
            onChange={(event) => setPageSize(event.currentTarget.value)}
            className="min-h-10 rounded-md border border-input bg-background px-3 py-2 text-foreground"
          />
          <p role="status" aria-live="polite">
            {message}
          </p>
          <button type="submit" disabled={!canManage || busy}>
            {busy ? "Saving…" : "Save catalog settings"}
          </button>
        </form>
      ) : (
        <p role="status">Store catalog settings require an authenticated CMS staff session.</p>
      )}
    </div>
  );

  return canRead ? <AdminShell>{content}</AdminShell> : <main>{content}</main>;
}
