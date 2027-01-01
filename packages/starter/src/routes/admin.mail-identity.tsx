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

const identity = z
  .object({
    name: z
      .string()
      .trim()
      .max(120)
      .refine((s) =>
        Array.from(s).every((character) => {
          const code = character.codePointAt(0) ?? 0;
          return code >= 32 && code !== 127 && character !== "<" && character !== ">";
        }),
      ),
    from: z.union([z.literal(""), z.email().max(254)]),
    replyTo: z.union([z.literal(""), z.email().max(254)]),
  })
  .refine((value) => !value.name || Boolean(value.from));
const notificationsSchema = z.object({
  customerOrderConfirmation: z.boolean(),
  customerOrderCompleted: z.boolean(),
  customerOrderNote: z.boolean(),
  customerOrderRefund: z.boolean(),
});
const saved = z.object({
  identity,
  notifications: notificationsSchema,
  version: z.string().regex(/^(0|[1-9]\d{0,15})$/),
});
const load = createServerFn({ method: "GET" }).handler(async () => {
  const response = await cmsCheckoutRequest(getRequest(), "tancommerceGetMailIdentitySettings", {});
  if (!response.ok) {
    return null;
  }
  const body: unknown = await response.json();
  return z
    .object({ result: saved.extend({ mailConfigured: z.boolean(), identityEnabled: z.boolean() }) })
    .parse(body).result;
});
export const Route = createFileRoute("/admin/mail-identity")({
  loader: () => load(),
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Commerce email identity · Admin" }] }),
  component: MailIdentity,
});

function MailIdentity() {
  const current = Route.useLoaderData();
  const router = useRouter();
  const { session } = Route.useRouteContext();
  const [value, setValue] = useState(current?.identity ?? { name: "", from: "", replyTo: "" });
  const [notifications, setNotifications] = useState(
    current?.notifications ?? {
      customerOrderConfirmation: true,
      customerOrderCompleted: true,
      customerOrderNote: true,
      customerOrderRefund: true,
    },
  );
  const [version, setVersion] = useState(current?.version);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const staff =
    (session.isAdmin || session.role === "editor") &&
    !session.agent &&
    !session.scope?.apiKeyId &&
    !session.scope?.collections;
  const canRead = staff && hasPermission(session, "content.read");
  const canWrite = staff && hasPermission(session, "content.write");
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canWrite || !version || !identity.safeParse(value).success) {
      return;
    }
    setBusy(true);
    try {
      const result = await checkoutCommand(
        "tancommerceSaveMailIdentitySettings",
        { identity: value, notifications, expectedVersion: version },
        saved,
      );
      setValue(result.identity);
      setNotifications(result.notifications);
      setVersion(result.version);
      setMessage("Email identity saved.");
      await router.invalidate();
    } catch {
      setMessage("Email identity could not be saved. Reload to check the current revision.");
    } finally {
      setBusy(false);
    }
  }
  const content = (
    <div className="cms-commerce-admin">
      <h1>Commerce email identity</h1>
      <p>
        Set the sender and reply address for the configured commerce mail adapter. The host must
        authorize the sender with its mail provider.
      </p>
      {canRead && current ? (
        <form onSubmit={(event) => void save(event)}>
          <p role="status">
            {current.mailConfigured
              ? "A mail adapter is configured."
              : "No mail adapter is configured."}
          </p>
          {(["name", "from", "replyTo"] as const).map((field) => (
            <label key={field}>
              {{ name: "Sender name", from: "Sender email", replyTo: "Reply-to email" }[field]}
              <input
                type={field === "name" ? "text" : "email"}
                value={value[field]}
                disabled={!canWrite || busy}
                maxLength={field === "name" ? 120 : 254}
                onChange={(event) => setValue({ ...value, [field]: event.currentTarget.value })}
              />
            </label>
          ))}
          <p>Leave fields empty to use the host adapter defaults. Preview does not send email.</p>
          <fieldset disabled={!canWrite || busy}>
            <legend>Customer order email notifications</legend>
            <label>
              <input
                type="checkbox"
                checked={notifications.customerOrderConfirmation}
                onChange={(event) =>
                  setNotifications({
                    ...notifications,
                    customerOrderConfirmation: event.currentTarget.checked,
                  })
                }
              />
              Payment confirmation
            </label>
            <label>
              <input
                type="checkbox"
                checked={notifications.customerOrderCompleted}
                onChange={(event) =>
                  setNotifications({
                    ...notifications,
                    customerOrderCompleted: event.currentTarget.checked,
                  })
                }
              />
              Order completed
            </label>
            <label>
              <input
                type="checkbox"
                checked={notifications.customerOrderNote}
                onChange={(event) =>
                  setNotifications({
                    ...notifications,
                    customerOrderNote: event.currentTarget.checked,
                  })
                }
              />
              Customer note
            </label>
            <label>
              <input
                type="checkbox"
                checked={notifications.customerOrderRefund}
                onChange={(event) =>
                  setNotifications({
                    ...notifications,
                    customerOrderRefund: event.currentTarget.checked,
                  })
                }
              />
              Refund recorded
            </label>
            <p>Disabled notifications are skipped when their order event occurs.</p>
          </fieldset>
          {identity.safeParse(value).success ? (
            <p>
              Sender preview ·{" "}
              {value.name ? `${value.name} <${value.from}>` : value.from || "Host default"} · Reply
              to · {value.replyTo || "Host default"}
            </p>
          ) : (
            <p role="status">Enter valid addresses and provide a sender address with a name.</p>
          )}
          <p role="status" aria-live="polite">
            {message}
          </p>
          <button type="submit" disabled={!canWrite || busy || !identity.safeParse(value).success}>
            Save email identity
          </button>
        </form>
      ) : (
        <p role="status">Email identity requires an authenticated CMS staff session.</p>
      )}
    </div>
  );
  return canRead ? <AdminShell>{content}</AdminShell> : <main>{content}</main>;
}
