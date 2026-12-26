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
  name: z.string().min(1).max(120),
  version: z.string().regex(/^(0|[1-9]\d{0,15})$/),
});

const load = createServerFn({ method: "GET" }).handler(async () => {
  const response = await cmsCheckoutRequest(getRequest(), "tancommerceGetStoreProfileSettings", {});
  if (!response.ok) {
    return null;
  }
  const body: unknown = await response.json();
  return z.object({ result: settingsSchema }).parse(body).result;
});

export const Route = createFileRoute("/admin/store-profile")({
  loader: () => load(),
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Store profile · Admin" }] }),
  component: StoreProfileSettings,
});

function StoreProfileSettings() {
  const current = Route.useLoaderData();
  const router = useRouter();
  const { session } = Route.useRouteContext();
  const [name, setName] = useState(current?.name ?? "");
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
        "tancommerceSaveStoreProfileSettings",
        { name, expectedVersion: version },
        settingsSchema,
      );
      setName(saved.name);
      setVersion(saved.version);
      setMessage("Store profile saved.");
      await router.invalidate();
    } catch {
      setMessage("Store profile was not saved. Reload to check the current revision and access.");
    } finally {
      setBusy(false);
    }
  }

  const content = (
    <div className="cms-commerce-admin">
      <h1>Store profile</h1>
      <p>Set the public name displayed in the starter storefront header and footer.</p>
      {current && canRead ? (
        <form onSubmit={(event) => void save(event)}>
          <label htmlFor="store-profile-name">Store name</label>
          <input
            id="store-profile-name"
            value={name}
            maxLength={120}
            required
            disabled={!canManage || busy}
            onChange={(event) => setName(event.currentTarget.value)}
            className="min-h-10 rounded-md border border-input bg-background px-3 py-2 text-foreground"
          />
          <p role="status" aria-live="polite">
            {message}
          </p>
          <button type="submit" disabled={!canManage || busy}>
            {busy ? "Saving…" : "Save store profile"}
          </button>
        </form>
      ) : (
        <p role="status">Store profile settings require an authenticated CMS staff session.</p>
      )}
    </div>
  );
  return canRead ? <AdminShell>{content}</AdminShell> : <main>{content}</main>;
}
