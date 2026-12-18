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

const settingsSchema = z.object({ enabled: z.boolean(), revision: z.number().int().nonnegative() });
const load = createServerFn({ method: "GET" }).handler(async () => {
  const response = await cmsCheckoutRequest(
    getRequest(),
    "tancommerceGetProductReviewSettings",
    {},
  );
  if (!response.ok) {
    return null;
  }
  const body: unknown = await response.json();
  return z.object({ result: settingsSchema }).parse(body).result;
});

export const Route = createFileRoute("/admin/review-settings")({
  loader: () => load(),
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Review settings · Admin" }] }),
  component: ReviewSettings,
});

function ReviewSettings() {
  const current = Route.useLoaderData();
  const router = useRouter();
  const { session } = Route.useRouteContext();
  const [enabled, setEnabled] = useState(current?.enabled ?? true);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const canManage =
    hasPermission(session, "content.write") &&
    !session.agent &&
    !session.scope?.apiKeyId &&
    !session.scope?.collections;

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!current || !canManage) {
      return;
    }
    setBusy(true);
    setMessage("Saving review settings.");
    try {
      await checkoutCommand(
        "tancommerceSaveProductReviewSettings",
        { enabled, expectedRevision: current.revision },
        settingsSchema,
      );
      setMessage("Review settings saved.");
      await router.invalidate();
    } catch {
      setMessage(
        "Review settings were not saved. Reload to check the current revision and access.",
      );
    } finally {
      setBusy(false);
    }
  }

  const content = (
    <div className="cms-commerce-admin">
      <h1>Review settings</h1>
      {current ? (
        <>
          <p>
            Store-wide setting, revision {current.revision}. Product-level settings are managed in
            each product editor. Changes apply to product reviews and rating summaries.
          </p>
          <form onSubmit={(event) => void save(event)}>
            <label className="cms-commerce-check" htmlFor="product-reviews-enabled">
              <input
                id="product-reviews-enabled"
                type="checkbox"
                checked={enabled}
                disabled={!canManage || busy}
                onChange={(event) => setEnabled(event.currentTarget.checked)}
              />
              Enable product reviews across the store
            </label>
            <p role="status" aria-live="polite">
              {message}
            </p>
            <button type="submit" disabled={!canManage || busy}>
              {busy ? "Saving…" : "Save review settings"}
            </button>
          </form>
        </>
      ) : (
        <p role="status">Review settings require an authenticated CMS staff session.</p>
      )}
    </div>
  );

  return hasPermission(session, "content.read") ? (
    <AdminShell>{content}</AdminShell>
  ) : (
    <main>{content}</main>
  );
}
