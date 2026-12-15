import { hasPermission } from "@tanstack/cms-core";
import { AdminShell } from "@tanstack/cms-ui-react/primitives";
import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { useState } from "react";
import { z } from "zod";
import { privateHeaders } from "../checkout-client.ts";
import { cmsCheckoutRequest } from "../checkout-host.ts";
import "../admin-commerce.css";

const provider = z.object({ providerId: z.string(), label: z.string() });
const load = createServerFn({ method: "GET" }).handler(async () => {
  const response = await cmsCheckoutRequest(
    getRequest(),
    "tancommerceListPaymentProviderConnections",
    {},
  );
  if (!response.ok) {
    return null;
  }
  const body: unknown = await response.json();
  return z.object({ result: z.array(provider) }).parse(body).result;
});

export const Route = createFileRoute("/admin/payment-providers")({
  loader: () => load(),
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Payment providers · Admin" }] }),
  component: PaymentProviders,
});

function PaymentProviders() {
  const providers = Route.useLoaderData();
  const { session } = Route.useRouteContext();
  const [message, setMessage] = useState("");
  const [checking, setChecking] = useState<string>();

  async function check(providerId: string, label: string) {
    setChecking(providerId);
    setMessage("Checking " + label + " connection.");
    try {
      const input = encodeURIComponent(JSON.stringify({ providerId }));
      const response = await fetch(
        "/api/cms/v1/ops/tancommerceCheckPaymentProviderConnection?input=" + input,
        { headers: { accept: "application/json" } },
      );
      if (!response.ok) {
        throw new Error("unavailable");
      }
      const body: unknown = await response.json();
      z.object({
        result: z.object({
          providerId: z.string(),
          label: z.string(),
          status: z.literal("authenticated"),
        }),
      }).parse(body);
      setMessage(label + " connection authenticated.");
    } catch {
      setMessage("The payment provider connection could not be verified.");
    } finally {
      setChecking(undefined);
    }
  }

  const content = (
    <div className="cms-commerce-admin">
      <h1>Payment provider connections</h1>
      <p>Run a read-only credential check for providers available to your staff role.</p>
      <p role="status" aria-live="polite">
        {message}
      </p>
      {providers === null ? (
        <p>Payment provider diagnostics are unavailable for this session.</p>
      ) : providers?.length ? (
        <ul>
          {providers.map((item) => (
            <li key={item.providerId}>
              <span>{item.label}</span>{" "}
              <button
                type="button"
                disabled={checking !== undefined}
                aria-label={"Check connection for " + item.label}
                onClick={() => void check(item.providerId, item.label)}
              >
                {checking === item.providerId ? "Checking…" : "Check connection"}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p>No payment providers are available to your staff role.</p>
      )}
    </div>
  );
  return hasPermission(session, "content.read") ? (
    <AdminShell>{content}</AdminShell>
  ) : (
    <main>{content}</main>
  );
}
