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
import { buildCustomerEmailPreview } from "../customer-email-preview.ts";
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
  customerBackorder: z.boolean(),
  customerOrderDetails: z.boolean(),
});
const hasUnsafeControlCharacters = (value: string) => {
  for (let index = 0; index < value.length; index++) {
    const codePoint = value.charCodeAt(index);
    if ((codePoint < 32 && ![9, 10, 13].includes(codePoint)) || codePoint === 127) {
      return true;
    }
  }
  return false;
};
const messageTemplate = z
  .object({
    subject: z
      .string()
      .trim()
      .max(200)
      .refine((value) => !/[\r\n]/.test(value)),
    additionalContent: z
      .string()
      .trim()
      .max(4000)
      .refine((value) => !hasUnsafeControlCharacters(value)),
  })
  .refine(
    (value) =>
      !/[{}]/.test(`${value.subject}\n${value.additionalContent}`.replaceAll("{order_number}", "")),
  );
const templatesSchema = z.object({
  customerOrderConfirmation: messageTemplate,
  customerOrderCompleted: messageTemplate,
  customerOrderNote: messageTemplate,
  customerOrderRefund: messageTemplate,
  customerBackorder: messageTemplate,
  customerOrderDetails: messageTemplate,
});
const saved = z.object({
  identity,
  notifications: notificationsSchema,
  templates: templatesSchema,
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
      customerBackorder: true,
      customerOrderDetails: true,
    },
  );
  const [templates, setTemplates] = useState(
    current?.templates ?? {
      customerOrderConfirmation: { subject: "", additionalContent: "" },
      customerOrderCompleted: { subject: "", additionalContent: "" },
      customerOrderNote: { subject: "", additionalContent: "" },
      customerOrderRefund: { subject: "", additionalContent: "" },
      customerBackorder: { subject: "", additionalContent: "" },
      customerOrderDetails: { subject: "", additionalContent: "" },
    },
  );
  const [version, setVersion] = useState(current?.version);
  const [previewViewport, setPreviewViewport] = useState<"desktop" | "mobile">("desktop");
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
        { identity: value, notifications, templates, expectedVersion: version },
        saved,
      );
      setValue(result.identity);
      setNotifications(result.notifications);
      setTemplates(result.templates);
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
            <label>
              <input
                type="checkbox"
                checked={notifications.customerBackorder}
                onChange={(event) =>
                  setNotifications({
                    ...notifications,
                    customerBackorder: event.currentTarget.checked,
                  })
                }
              />
              Customer backorder
            </label>
            <label>
              <input
                type="checkbox"
                checked={notifications.customerOrderDetails}
                onChange={(event) =>
                  setNotifications({
                    ...notifications,
                    customerOrderDetails: event.currentTarget.checked,
                  })
                }
              />
              Order details
            </label>
            <p>Disabled notifications are skipped when their order event occurs.</p>
          </fieldset>
          <fieldset disabled={!canWrite || busy}>
            <legend>Customer email content</legend>
            <div aria-label="Email preview size" role="group">
              <button
                type="button"
                aria-pressed={previewViewport === "desktop"}
                onClick={() => setPreviewViewport("desktop")}
              >
                Desktop preview
              </button>
              <button
                type="button"
                aria-pressed={previewViewport === "mobile"}
                onClick={() => setPreviewViewport("mobile")}
              >
                Mobile preview
              </button>
            </div>
            {(
              [
                ["customerOrderConfirmation", "Payment confirmation"],
                ["customerOrderCompleted", "Order completed"],
                ["customerOrderNote", "Customer note"],
                ["customerOrderRefund", "Refund recorded"],
                ["customerBackorder", "Backorder update"],
                ["customerOrderDetails", "Order details"],
              ] as const
            ).map(([key, label]) => (
              <section key={key} aria-label={`${label} email content`}>
                <h2>{label}</h2>
                <label>
                  Subject
                  <input
                    type="text"
                    value={templates[key].subject}
                    maxLength={200}
                    onChange={(event) =>
                      setTemplates({
                        ...templates,
                        [key]: { ...templates[key], subject: event.currentTarget.value },
                      })
                    }
                  />
                </label>
                <label>
                  Additional content
                  <textarea
                    value={templates[key].additionalContent}
                    maxLength={4000}
                    rows={4}
                    onChange={(event) =>
                      setTemplates({
                        ...templates,
                        [key]: { ...templates[key], additionalContent: event.currentTarget.value },
                      })
                    }
                  />
                </label>
                <details>
                  <summary>Preview {label.toLowerCase()} email</summary>
                  {(() => {
                    const preview = buildCustomerEmailPreview(key, templates[key]);
                    return (
                      <article
                        aria-label={`${label} email preview`}
                        style={{
                          boxSizing: "border-box",
                          width:
                            previewViewport === "mobile" ? "min(100%, 375px)" : "min(100%, 680px)",
                          minHeight: "20rem",
                          margin: "1rem auto",
                          padding: "1.5rem",
                          overflowWrap: "anywhere",
                          border: "1px solid #d1d5db",
                          borderRadius: "0.5rem",
                          background: "#ffffff",
                          color: "#111827",
                          fontFamily: "Arial, sans-serif",
                        }}
                      >
                        <p style={{ color: "#4b5563", fontSize: "0.875rem" }}>
                          {value.name || "Your store"}
                        </p>
                        <h3 style={{ color: "#111827", fontSize: "1.25rem" }}>{preview.subject}</h3>
                        <p style={{ whiteSpace: "pre-wrap", lineHeight: 1.6 }}>{preview.text}</p>
                        <small style={{ color: "#6b7280" }}>
                          Sample order {preview.orderNumber}. This preview uses sample content and
                          sends no email.
                        </small>
                      </article>
                    );
                  })()}
                </details>
              </section>
            ))}
            <p>
              Use {`{order_number}`} to include the order number. Additional content is plain text.
            </p>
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
