import { createFileRoute, useRouter } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { useState } from "react";
import type { FormEvent } from "react";
import { z } from "zod";
import { checkoutCommand, privateHeaders } from "../checkout-client.ts";
import { cmsCheckoutRequest } from "../checkout-host.ts";
import { Button } from "../components/ui/button.tsx";
import { sellerApplication, sellerApplicationStatusLabel } from "../seller-application.ts";
import { sellerEnrollmentLinks } from "../seller-enrollment.server.ts";
import { StoreShell } from "../store-shell.tsx";
import "./storefront.css";

const load = createServerFn({ method: "GET" }).handler(async () => {
  const request = getRequest();
  const response = await cmsCheckoutRequest(request, "tancommerceGetSellerApplication", {});
  if (!response.ok) {
    return {
      available: false as const,
      enrollment:
        response.status === 401 || response.status === 403
          ? await sellerEnrollmentLinks(request)
          : null,
    };
  }
  const body: unknown = await response.json();
  const parsed = z.object({ result: sellerApplication.nullable() }).safeParse(body);
  if (!parsed.success) {
    return { available: false as const, enrollment: null };
  }
  if (parsed.data.result) {
    return {
      available: true as const,
      application: parsed.data.result,
      payoutCountries: null,
      intakeOpen: true,
    };
  }
  const countriesResponse = await cmsCheckoutRequest(
    request,
    "tancommerceListSellerApplicationPayoutCountries",
    {},
  );
  const countries = countriesResponse.ok
    ? z
        .object({ result: z.array(z.string().regex(/^[A-Z]{2}$/)).nullable() })
        .safeParse(await countriesResponse.json()).data
    : undefined;
  return {
    available: true as const,
    application: null,
    payoutCountries: countries?.result ?? null,
    intakeOpen: !!countries && countries.result?.length !== 0,
  };
});

export const Route = createFileRoute("/seller/apply")({
  loader: () => load(),
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Seller application · TanCommerce" }] }),
  component: SellerApplication,
});

const regionNames = new Intl.DisplayNames("en", { type: "region" });

function SellerApplication() {
  const result = Route.useLoaderData();
  const router = useRouter();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const payoutCountry = String(form.get("payoutCountry") ?? "").trim();
    const website = String(form.get("website") ?? "").trim();
    setBusy(true);
    setMessage("");
    try {
      await checkoutCommand(
        "tancommerceSubmitSellerApplication",
        {
          displayName: String(form.get("displayName") ?? ""),
          description: String(form.get("description") ?? ""),
          ...(payoutCountry && { payoutCountry }),
          ...(website && { website }),
        },
        sellerApplication,
      );
      await router.invalidate();
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "The application could not be submitted.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <StoreShell>
      <main className="mx-auto flex w-full max-w-2xl flex-col gap-5 px-4 py-10">
        <h1 className="text-3xl font-semibold">Seller application</h1>
        {result.available ? (
          result.application ? (
            <section className="flex flex-col gap-3 rounded-lg border p-5">
              <h2 className="text-xl font-semibold">{result.application.displayName}</h2>
              <p role="status">{sellerApplicationStatusLabel[result.application.status]}</p>
              <p className="whitespace-pre-wrap break-words">{result.application.description}</p>
              {result.application.payoutCountry && (
                <p>Payout country: {result.application.payoutCountry}</p>
              )}
              {result.application.website && (
                <p className="break-all">Website: {result.application.website}</p>
              )}
            </section>
          ) : result.intakeOpen ? (
            <form
              onSubmit={(event) => void submit(event)}
              className="flex flex-col items-start gap-4"
            >
              <label className="flex w-full flex-col gap-1">
                Seller name
                <input
                  className="rounded border px-3 py-2"
                  name="displayName"
                  required
                  maxLength={120}
                />
              </label>
              <label className="flex w-full flex-col gap-1">
                Tell us what you sell
                <textarea
                  className="rounded border px-3 py-2"
                  name="description"
                  required
                  maxLength={4000}
                  rows={5}
                />
              </label>
              {result.payoutCountries && (
                <label className="flex w-full flex-col gap-1">
                  Payout country
                  <select
                    className="rounded border px-3 py-2"
                    name="payoutCountry"
                    required
                    defaultValue=""
                  >
                    <option value="" disabled>
                      Select a country
                    </option>
                    {result.payoutCountries.map((code) => (
                      <option key={code} value={code}>
                        {regionNames.of(code) ?? code}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label className="flex w-full flex-col gap-1">
                Website (optional)
                <input
                  className="rounded border px-3 py-2"
                  name="website"
                  type="url"
                  maxLength={2048}
                />
              </label>
              <Button type="submit" disabled={busy}>
                {busy ? "Submitting…" : "Submit application"}
              </Button>
            </form>
          ) : (
            <p role="status">Seller applications are currently unavailable.</p>
          )
        ) : result.enrollment ? (
          <section className="flex flex-col items-start gap-3">
            <p role="status">Use a verified account to apply to sell.</p>
            {result.enrollment.signUp && (
              <a className="underline" href={result.enrollment.signUp}>
                Create an account
              </a>
            )}
            {result.enrollment.signIn && (
              <a className="underline" href={result.enrollment.signIn}>
                Sign in
              </a>
            )}
          </section>
        ) : (
          <p role="status">
            Seller applications require a verified account and must be enabled by the store.
          </p>
        )}
        {message && <p role="alert">{message}</p>}
      </main>
    </StoreShell>
  );
}
