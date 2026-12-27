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

const modeSchema = z.enum(["public", "coming_soon", "private"]);
const scopeSchema = z.enum(["commerce", "site"]);
const settingsSchema = z.object({
  mode: modeSchema,
  scope: scopeSchema,
  version: z.string().regex(/^(0|[1-9]\d{0,15})$/),
});

const load = createServerFn({ method: "GET" }).handler(async () => {
  const response = await cmsCheckoutRequest(
    getRequest(),
    "tancommerceGetStoreVisibilitySettings",
    {},
  );
  if (!response.ok) {
    return null;
  }
  const body: unknown = await response.json();
  return z.object({ result: settingsSchema }).parse(body).result;
});

export const Route = createFileRoute("/admin/store-visibility")({
  loader: () => load(),
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Store visibility · Admin" }] }),
  component: StoreVisibilitySettings,
});

function StoreVisibilitySettings() {
  const current = Route.useLoaderData();
  const router = useRouter();
  const { session } = Route.useRouteContext();
  const [mode, setMode] = useState(current?.mode ?? "public");
  const [scope, setScope] = useState(current?.scope ?? "commerce");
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
    setBusy(true);
    try {
      const saved = await checkoutCommand(
        "tancommerceSaveStoreVisibilitySettings",
        { policy: { mode, scope }, expectedVersion: version },
        settingsSchema,
      );
      setMode(saved.mode);
      setScope(saved.scope);
      setVersion(saved.version);
      setMessage("Store visibility saved.");
      await router.invalidate();
    } catch {
      setMessage(
        "Store visibility was not saved. Reload to check the current revision and access.",
      );
    } finally {
      setBusy(false);
    }
  }

  const content = (
    <div className="cms-commerce-admin">
      <h1>Store visibility</h1>
      <p>
        Choose whether visitors can access the storefront. Authorized CMS staff can preview
        restricted pages.
      </p>
      {current && canRead ? (
        <form onSubmit={(event) => void save(event)}>
          <label htmlFor="visibility-mode">Visibility</label>
          <select
            id="visibility-mode"
            value={mode}
            disabled={!canManage || busy}
            onChange={(event) => setMode(modeSchema.parse(event.currentTarget.value))}
            className="min-h-10 rounded-md border border-input bg-background px-3 py-2 text-foreground"
          >
            <option value="public">Public</option>
            <option value="coming_soon">Coming soon</option>
            <option value="private">Private</option>
          </select>
          <label htmlFor="visibility-scope">Scope</label>
          <select
            id="visibility-scope"
            value={scope}
            disabled={!canManage || busy}
            onChange={(event) => setScope(scopeSchema.parse(event.currentTarget.value))}
            className="min-h-10 rounded-md border border-input bg-background px-3 py-2 text-foreground"
          >
            <option value="commerce">Storefront</option>
            <option value="site">Entire site</option>
          </select>
          <p role="status" aria-live="polite">
            {message}
          </p>
          <button type="submit" disabled={!canManage || busy}>
            {busy ? "Saving…" : "Save visibility"}
          </button>
        </form>
      ) : (
        <p role="status">Store visibility settings require an authenticated CMS staff session.</p>
      )}
    </div>
  );
  return canRead ? <AdminShell>{content}</AdminShell> : <main>{content}</main>;
}
