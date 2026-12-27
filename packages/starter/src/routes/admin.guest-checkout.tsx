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

const settings = z.object({
  guestCheckoutEnabled: z.boolean(),
  version: z.string().regex(/^(0|[1-9]\d{0,15})$/),
});
const load = createServerFn({ method: "GET" }).handler(async () => {
  const response = await cmsCheckoutRequest(
    getRequest(),
    "tancommerceGetGuestCheckoutSettings",
    {},
  );
  if (!response.ok) {
    return null;
  }
  const body: unknown = await response.json();
  return z.object({ result: settings }).parse(body).result;
});

export const Route = createFileRoute("/admin/guest-checkout")({
  loader: () => load(),
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Guest checkout · Admin" }] }),
  component: GuestCheckout,
});

function GuestCheckout() {
  const current = Route.useLoaderData();
  const router = useRouter();
  const { session } = Route.useRouteContext();
  const [enabled, setEnabled] = useState(current?.guestCheckoutEnabled ?? true);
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
        "tancommerceSaveGuestCheckoutSettings",
        { guestCheckoutEnabled: enabled, expectedVersion: version },
        settings,
      );
      setVersion(saved.version);
      setMessage("Guest checkout settings saved.");
      await router.invalidate();
    } catch {
      setMessage("Settings could not be saved. Reload to check access and the current revision.");
    } finally {
      setBusy(false);
    }
  }

  const content = (
    <div className="cms-commerce-admin">
      <h1>Guest checkout</h1>
      <p>Choose whether shoppers can complete checkout without signing in.</p>
      {canRead && current ? (
        <form onSubmit={(event) => void save(event)}>
          <label>
            <input
              type="checkbox"
              checked={enabled}
              disabled={!canWrite || busy}
              onChange={(event) => setEnabled(event.currentTarget.checked)}
            />
            Allow guest checkout
          </label>
          <p>When disabled, shoppers must sign in before confirming an order.</p>
          <p role="status" aria-live="polite">
            {message}
          </p>
          <button type="submit" disabled={!canWrite || busy}>
            {busy ? "Saving…" : "Save guest checkout"}
          </button>
        </form>
      ) : (
        <p role="status">Guest checkout settings require an authenticated CMS staff session.</p>
      )}
    </div>
  );
  return canRead ? <AdminShell>{content}</AdminShell> : <main>{content}</main>;
}
