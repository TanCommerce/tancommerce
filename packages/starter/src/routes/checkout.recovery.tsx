import { StoreShell } from "../store-shell.tsx";
import { Button } from "../components/ui/button.tsx";
import { Field, FieldGroup, FieldLabel } from "../components/ui/field.tsx";
import { Input } from "../components/ui/input.tsx";
import "./storefront.css";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { privateHeaders } from "../checkout-client.ts";

export const Route = createFileRoute("/checkout/recovery")({
  headers: () => privateHeaders,
  head: () => ({
    meta: [
      { title: "Recover an order · TanCommerce" },
      { name: "referrer", content: "no-referrer" },
    ],
  }),
  component: Recovery,
});

function Recovery() {
  const [token, setToken] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    const consumeFragment = () => {
      if (active && window.location.hash) {
        const fragment = window.location.hash.slice(1);
        window.history.replaceState(
          window.history.state,
          "",
          window.location.pathname + window.location.search,
        );
        setToken(fragment);
      }
    };
    window.addEventListener("hashchange", consumeFragment);
    queueMicrotask(consumeFragment);
    return () => {
      active = false;
      window.removeEventListener("hashchange", consumeFragment);
    };
  }, []);

  async function send(path: "request" | "redeem", input: Record<string, string>) {
    setBusy(true);
    try {
      const response = await fetch("/checkout/recovery/" + path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(input),
      });
      if (
        path === "redeem" &&
        response.redirected &&
        new URL(response.url).pathname === "/checkout/recovery/order"
      ) {
        setToken("");
        window.location.assign("/checkout/recovery/order");
        return;
      }
      setMessage(
        response.ok
          ? "If the order is eligible, a recovery link will be sent."
          : path === "redeem"
            ? "This recovery link is invalid or expired."
            : "Recovery is currently unavailable.",
      );
    } catch {
      setMessage("The request could not be completed. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <StoreShell>
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 py-10 sm:py-16">
        <a href="/">Back to catalog</a>
        <h1 className="m-0 text-3xl font-semibold tracking-tight sm:text-4xl">
          Recover a guest order
        </h1>
        <p className="m-0 text-muted-foreground">
          Use the order reference and email from your checkout to request a recovery link.
        </p>
        {token ? (
          <form
            className="flex flex-wrap gap-3"
            method="post"
            action="/checkout/recovery/redeem"
            onSubmit={(event) => {
              event.preventDefault();
              void send("redeem", { token });
            }}
          >
            <Button type="submit" disabled={busy}>
              Open recovered order
            </Button>
          </form>
        ) : (
          <form
            className="flex flex-wrap gap-3"
            method="post"
            action="/checkout/recovery/request"
            onSubmit={(event) => {
              event.preventDefault();
              const form = new FormData(event.currentTarget);
              void send("request", {
                orderReference: String(form.get("orderReference")),
                email: String(form.get("email")),
              });
            }}
          >
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="reference">Order reference</FieldLabel>
                <Input id="reference" name="orderReference" required maxLength={150} />
              </Field>
              <Field>
                <FieldLabel htmlFor="mail">Email used at checkout</FieldLabel>
                <Input id="mail" name="email" type="email" autoComplete="email" required />
              </Field>
            </FieldGroup>
            <Button type="submit" disabled={busy}>
              Send recovery link
            </Button>
          </form>
        )}
        <p role="status">{message}</p>
      </div>
    </StoreShell>
  );
}
