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
  notice: z.string().max(2000),
  version: z.string().regex(/^(0|[1-9]\d{0,15})$/),
});
const load = createServerFn({ method: "GET" }).handler(async () => {
  const response = await cmsCheckoutRequest(
    getRequest(),
    "tancommerceGetCheckoutPrivacyNoticeSettings",
    {},
  );
  if (!response.ok) {
    return null;
  }
  const body: unknown = await response.json();
  return z.object({ result: settings }).parse(body).result;
});

export const Route = createFileRoute("/admin/checkout-privacy")({
  loader: () => load(),
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Checkout privacy notice · Admin" }] }),
  component: CheckoutPrivacyNotice,
});

function CheckoutPrivacyNotice() {
  const current = Route.useLoaderData();
  const router = useRouter();
  const { session } = Route.useRouteContext();
  const [notice, setNotice] = useState(current?.notice ?? "");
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
        "tancommerceSaveCheckoutPrivacyNoticeSettings",
        { notice, expectedVersion: version },
        settings,
      );
      setNotice(saved.notice);
      setVersion(saved.version);
      setMessage("Checkout privacy notice settings saved.");
      await router.invalidate();
    } catch {
      setMessage("Settings could not be saved. Reload to check access and the current revision.");
    } finally {
      setBusy(false);
    }
  }

  const content = (
    <div className="cms-commerce-admin">
      <h1>Checkout privacy notice</h1>
      <p>Enter the plain-text notice shown to shoppers during checkout. Leave empty to hide it.</p>
      {canRead && current ? (
        <form onSubmit={(event) => void save(event)}>
          <label htmlFor="checkout-privacy-notice">Notice</label>
          <textarea
            id="checkout-privacy-notice"
            value={notice}
            maxLength={2000}
            disabled={!canWrite || busy}
            onChange={(event) => setNotice(event.currentTarget.value)}
          />
          <p role="status" aria-live="polite">
            {message}
          </p>
          <button type="submit" disabled={!canWrite || busy}>
            {busy ? "Saving…" : "Save checkout privacy notice"}
          </button>
        </form>
      ) : (
        <p role="status">
          Checkout privacy notice settings require an authenticated CMS staff session.
        </p>
      )}
    </div>
  );
  return canRead ? <AdminShell>{content}</AdminShell> : <main>{content}</main>;
}
