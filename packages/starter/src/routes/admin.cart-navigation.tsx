import { hasPermission } from "@tanstack/cms-core";
import { AdminShell } from "@tanstack/cms-ui-react/primitives";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { useState } from "react";
import { z } from "zod";
import { checkoutCommand, privateHeaders } from "../checkout-client.ts";
import { cmsCheckoutRequest } from "../checkout-host.ts";
import "../admin-commerce.css";

const settings = z.object({
  redirectAfterAdd: z.boolean(),
  version: z.string().regex(/^(0|[1-9]\d{0,15})$/),
});
const load = createServerFn({ method: "GET" }).handler(async () => {
  const response = await cmsCheckoutRequest(
    getRequest(),
    "tancommerceGetCartNavigationSettings",
    {},
  );
  if (!response.ok) {
    return null;
  }
  const body: unknown = await response.json();
  return z.object({ result: settings }).parse(body).result;
});

export const Route = createFileRoute("/admin/cart-navigation")({
  loader: () => load(),
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Cart navigation · Admin" }] }),
  component: CartNavigation,
});

function CartNavigation() {
  const current = Route.useLoaderData();
  const { session } = Route.useRouteContext();
  const router = useRouter();
  const [redirect, setRedirect] = useState(current?.redirectAfterAdd ?? false);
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

  async function save() {
    if (!canWrite || !version || busy) {
      return;
    }
    setBusy(true);
    try {
      const saved = await checkoutCommand(
        "tancommerceSaveCartNavigationSettings",
        { redirectAfterAdd: redirect, expectedVersion: version },
        settings,
      );
      setVersion(saved.version);
      setRedirect(saved.redirectAfterAdd);
      setMessage("Cart navigation saved.");
      await router.invalidate();
    } catch {
      setMessage("Cart navigation could not be saved. Reload to check the current revision.");
    } finally {
      setBusy(false);
    }
  }

  const content = (
    <div className="cms-commerce-admin">
      <h1>Cart navigation</h1>
      {canRead && current ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <label>
            <input
              type="checkbox"
              checked={redirect}
              disabled={!canWrite || busy}
              onChange={(event) => setRedirect(event.target.checked)}
            />{" "}
            Redirect to cart review after adding a product
          </label>
          <p role="status">{message}</p>
          <button type="submit" disabled={!canWrite || busy}>
            {busy ? "Saving…" : "Save cart navigation"}
          </button>
        </form>
      ) : (
        <p role="status">Cart navigation requires an authenticated CMS staff session.</p>
      )}
    </div>
  );
  return canRead ? <AdminShell>{content}</AdminShell> : <main>{content}</main>;
}
