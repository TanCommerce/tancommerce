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
  const request = getRequest();
  async function read(name: string) {
    const response = await cmsCheckoutRequest(request, name, {});
    if (!response.ok) {
      return null;
    }
    const body: unknown = await response.json();
    return z.object({ result: settings }).parse(body).result;
  }
  const [checkout, registration] = await Promise.all([
    read("tancommerceGetCheckoutPrivacyNoticeSettings"),
    read("tancommerceGetRegistrationPrivacyNoticeSettings"),
  ]);
  return { checkout, registration };
});

export const Route = createFileRoute("/admin/checkout-privacy")({
  loader: () => load(),
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Privacy notices · Admin" }] }),
  component: PrivacyNotices,
});

function NoticeForm({
  kind,
  current,
  canWrite,
}: {
  kind: "checkout" | "registration";
  current: z.infer<typeof settings>;
  canWrite: boolean;
}) {
  const router = useRouter();
  const [notice, setNotice] = useState(current.notice);
  const [version, setVersion] = useState(current.version);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canWrite) {
      return;
    }
    setBusy(true);
    try {
      const saved = await checkoutCommand(
        kind === "checkout"
          ? "tancommerceSaveCheckoutPrivacyNoticeSettings"
          : "tancommerceSaveRegistrationPrivacyNoticeSettings",
        { notice, expectedVersion: version },
        settings,
      );
      setNotice(saved.notice);
      setVersion(saved.version);
      setMessage("Privacy notice settings saved.");
      await router.invalidate();
    } catch {
      setMessage("Settings could not be saved. Reload to check access and the current revision.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section>
      <h2>{kind === "checkout" ? "Checkout" : "Registration"} privacy notice</h2>
      <p>Enter the plain-text notice shown during {kind}. Leave empty to hide it.</p>
      <form onSubmit={(event) => void save(event)}>
        <label htmlFor={kind + "-privacy-notice"}>Notice</label>
        <textarea
          id={kind + "-privacy-notice"}
          value={notice}
          maxLength={2000}
          disabled={!canWrite || busy}
          onChange={(event) => setNotice(event.currentTarget.value)}
        />
        <p role="status" aria-live="polite">
          {message}
        </p>
        <button type="submit" disabled={!canWrite || busy}>
          {busy ? "Saving…" : "Save " + kind + " privacy notice"}
        </button>
      </form>
    </section>
  );
}

function PrivacyNotices() {
  const current = Route.useLoaderData();
  const { session } = Route.useRouteContext();
  const staff =
    (session.isAdmin || session.role === "editor") &&
    !session.agent &&
    !session.scope?.apiKeyId &&
    !session.scope?.collections;
  const canRead = staff && hasPermission(session, "content.read");
  const canWrite = staff && hasPermission(session, "content.write");
  const content = (
    <div className="cms-commerce-admin">
      <h1>Privacy notices</h1>
      {canRead && current.checkout && current.registration ? (
        <>
          <NoticeForm
            key="checkout"
            kind="checkout"
            current={current.checkout}
            canWrite={canWrite}
          />
          <NoticeForm
            key="registration"
            kind="registration"
            current={current.registration}
            canWrite={canWrite}
          />
        </>
      ) : (
        <p role="status">Privacy notice settings require an authenticated CMS staff session.</p>
      )}
    </div>
  );
  return canRead ? <AdminShell>{content}</AdminShell> : <main>{content}</main>;
}
