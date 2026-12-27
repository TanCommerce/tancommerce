import { hasPermission } from "@tanstack/cms-core";
import { AdminShell, ImageField } from "@tanstack/cms-ui-react/primitives";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { useState } from "react";
import type { FormEvent } from "react";
import { z } from "zod";
import { checkoutCommand, privateHeaders } from "../checkout-client.ts";
import { cmsCheckoutRequest } from "../checkout-host.ts";
import "../admin-commerce.css";

const image = z.union([
  z.literal(""),
  z.string().regex(/^\/api\/media\/[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/),
]);
const settings = z.object({ image, version: z.string().regex(/^(0|[1-9]\d{0,15})$/) });
const load = createServerFn({ method: "GET" }).handler(async () => {
  const response = await cmsCheckoutRequest(
    getRequest(),
    "tancommerceGetPlaceholderImageSettings",
    {},
  );
  if (!response.ok) {
    return null;
  }
  const body: unknown = await response.json();
  return z.object({ result: settings }).parse(body).result;
});
export const Route = createFileRoute("/admin/placeholder-image")({
  loader: () => load(),
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Product placeholder image · Admin" }] }),
  component: PlaceholderImage,
});

function PlaceholderImage() {
  const current = Route.useLoaderData();
  const router = useRouter();
  const { session } = Route.useRouteContext();
  const [selected, setSelected] = useState(current?.image ?? "");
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
    if (!canWrite || !version || !image.safeParse(selected).success) {
      return;
    }
    setBusy(true);
    try {
      const saved = await checkoutCommand(
        "tancommerceSavePlaceholderImageSettings",
        { image: selected, expectedVersion: version },
        settings,
      );
      setSelected(saved.image);
      setVersion(saved.version);
      setMessage("Placeholder image saved.");
      await router.invalidate();
    } catch {
      setMessage("The image could not be saved. Reload to check the current revision.");
    } finally {
      setBusy(false);
    }
  }
  const content = (
    <div className="cms-commerce-admin">
      <h1>Product placeholder image</h1>
      <p>Choose a CMS media image for products without their own image.</p>
      {canRead && current ? (
        <form onSubmit={(event) => void save(event)}>
          {canWrite && !busy ? <ImageField value={selected} onChange={setSelected} /> : null}
          <p role="status" aria-live="polite">
            {message}
          </p>
          <button type="submit" disabled={!canWrite || busy || !image.safeParse(selected).success}>
            {busy ? "Saving…" : "Save placeholder image"}
          </button>
          {canWrite ? (
            <button type="button" disabled={busy} onClick={() => setSelected("")}>
              Clear image
            </button>
          ) : null}
        </form>
      ) : (
        <p role="status">Placeholder settings require an authenticated CMS staff session.</p>
      )}
    </div>
  );
  return canRead ? <AdminShell>{content}</AdminShell> : <main>{content}</main>;
}
