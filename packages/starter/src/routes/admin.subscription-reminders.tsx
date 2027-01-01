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

const leadDays = z.number().int().min(1).max(365);
const policySchema = z.object({
  yearly: z.array(leadDays).max(2),
  multi_month: z.array(leadDays).max(2),
  monthly_or_shorter: z.array(leadDays).max(1),
});
const settingsSchema = z.object({
  policy: policySchema,
  ukCoolingOffEnabled: z.boolean(),
  version: z.string().regex(/^(0|[1-9]\d{0,15})$/),
});
const load = createServerFn({ method: "GET" }).handler(async () => {
  const response = await cmsCheckoutRequest(
    getRequest(),
    "tancommerceGetStripeSubscriptionReminderSettings",
    {},
  );
  if (!response.ok) {
    return null;
  }
  const body: unknown = await response.json();
  return z.object({ result: settingsSchema }).parse(body).result;
});

export const Route = createFileRoute("/admin/subscription-reminders")({
  loader: () => load(),
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Subscription reminders · Admin" }] }),
  component: SubscriptionReminders,
});

function SubscriptionReminders() {
  const current = Route.useLoaderData();
  const router = useRouter();
  const { session } = Route.useRouteContext();
  const [policy, setPolicy] = useState(
    current?.policy ?? {
      yearly: [],
      multi_month: [],
      monthly_or_shorter: [],
    },
  );
  const [version, setVersion] = useState(current?.version);
  const [ukCoolingOffEnabled, setUkCoolingOffEnabled] = useState(
    current?.ukCoolingOffEnabled ?? false,
  );
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const safeSession = !session.agent && !session.scope?.apiKeyId && !session.scope?.collections;
  const canRead = safeSession && hasPermission(session, "content.read");
  const canManage = safeSession && hasPermission(session, "content.write");

  function update(group: keyof typeof policy, value: string) {
    const days = value
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean)
      .map(Number);
    setPolicy({ ...policy, [group]: days });
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!current || !version || !canManage) {
      return;
    }
    const parsed = policySchema.safeParse(policy);
    if (!parsed.success) {
      setMessage(
        "Enter whole-number lead times from 1 to 365 days; yearly and multi-month plans allow two reminders.",
      );
      return;
    }
    setBusy(true);
    setMessage("Saving subscription reminder settings.");
    try {
      const saved = await checkoutCommand(
        "tancommerceSaveStripeSubscriptionReminderSettings",
        { policy: parsed.data, ukCoolingOffEnabled, expectedVersion: version },
        settingsSchema,
      );
      setPolicy(saved.policy);
      setUkCoolingOffEnabled(saved.ukCoolingOffEnabled);
      setVersion(saved.version);
      setMessage("Subscription reminder settings saved.");
      await router.invalidate();
    } catch {
      setMessage("Settings were not saved. Reload to check staff access and the current revision.");
    } finally {
      setBusy(false);
    }
  }

  const content = (
    <div className="cms-commerce-admin">
      <h1>Stripe subscription reminders</h1>
      <p>
        Set lead times in days before the next automatic renewal. Separate a plan group’s two
        reminders with commas, ordered from earlier to later. Leave a group empty to disable its
        reminders. Yearly and multi-month plans support two reminders; monthly or shorter plans
        support one.
      </p>
      <p>
        TanCommerce verifies Stripe subscription, invoice preview, and payment method before
        sending. A host scheduler and mail adapter must be configured. These settings do not enable
        Paystack or Flutterwave reminders. Trial-ending notices are sent with a verified first
        payment reminder. UK cooling-off notices require the host to supply a server-validated UK
        billing country; enabling this option does not certify legal compliance.
      </p>
      {current && canRead ? (
        <form onSubmit={(event) => void save(event)} className="grid max-w-xl gap-5">
          {(
            [
              ["yearly", "Yearly plans", 2],
              ["multi_month", "Multi-month plans", 2],
              ["monthly_or_shorter", "Monthly or shorter plans", 1],
            ] as const
          ).map(([group, label, max]) => (
            <label
              key={group}
              className="grid gap-2 text-sm font-medium"
              htmlFor={`reminder-${group}`}
            >
              {label} lead times (days)
              <input
                id={`reminder-${group}`}
                type="text"
                inputMode="numeric"
                value={policy[group].join(", ")}
                disabled={!canManage || busy}
                onChange={(event) => update(group, event.currentTarget.value)}
                placeholder={`e.g. ${max === 2 ? "30, 7" : "7"}`}
                className="min-h-10 rounded-md border border-input bg-background px-3 py-2 text-foreground"
              />
            </label>
          ))}
          <label className="flex items-start gap-3 text-sm">
            <input
              type="checkbox"
              checked={ukCoolingOffEnabled}
              disabled={!canManage || busy}
              onChange={(event) => setUkCoolingOffEnabled(event.currentTarget.checked)}
            />
            <span>
              <span className="block font-medium">Enable eligible UK cooling-off notices</span>
              <span className="block text-muted-foreground">
                Notices are sent only for eligible Stripe card renewals when the host provides a
                server-validated GB billing country. The 14-day period starts when the notice is
                sent. Review your legal obligations; this setting is not legal advice or a
                compliance certification.
              </span>
            </span>
          </label>
          <p role="status" aria-live="polite">
            {message}
          </p>
          <button type="submit" disabled={!canManage || busy}>
            {busy ? "Saving…" : "Save reminder settings"}
          </button>
        </form>
      ) : (
        <p role="status">Reminder settings require an authenticated CMS staff session.</p>
      )}
    </div>
  );
  return hasPermission(session, "content.read") ? (
    <AdminShell>{content}</AdminShell>
  ) : (
    <main>{content}</main>
  );
}
