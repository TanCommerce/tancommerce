import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { privateHeaders } from "../checkout-client.ts";
import { Button } from "../components/ui/button.tsx";
import { StoreShell } from "../store-shell.tsx";
import "./storefront.css";

export const Route = createFileRoute("/cart/recover")({
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Cart recovery · TanCommerce" }] }),
  component: CartRecovery,
});

function CartRecovery() {
  const [link, setLink] = useState<{ token: string; optOut: boolean }>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    let active = true;
    function readLink() {
      if (!active || !window.location.hash) {
        return;
      }
      const match = /^(opt-out:)?([A-Za-z0-9_-]{43})$/.exec(window.location.hash.slice(1));
      window.history.replaceState(window.history.state, "", window.location.pathname);
      setMessage("");
      setLink(match ? { token: match[2], optOut: Boolean(match[1]) } : undefined);
    }

    window.addEventListener("hashchange", readLink);
    queueMicrotask(readLink);
    return () => {
      active = false;
      window.removeEventListener("hashchange", readLink);
    };
  }, []);

  async function redeem() {
    if (!link) {
      return;
    }
    setBusy(true);
    try {
      const response = await fetch("/cart/recover/redeem", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(link),
      });
      if (response.status === 204) {
        setLink(undefined);
        if (!link.optOut) {
          window.location.assign("/checkout");
          return;
        }
        setMessage("Cart reminder turned off.");
      } else {
        setMessage(
          response.status === 409
            ? "The cart could not be restored. Check your current cart and product availability."
            : "This cart recovery link is unavailable.",
        );
      }
    } catch {
      setMessage("The request could not be completed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <StoreShell>
      <section className="mx-auto flex w-full max-w-3xl flex-col gap-4 py-10">
        <h1>{link?.optOut ? "Turn off cart reminder" : "Recover your cart"}</h1>
        {link && (
          <Button disabled={busy} onClick={() => void redeem()}>
            {link.optOut ? "Turn off reminder" : "Restore cart"}
          </Button>
        )}
        {message && <p role="status">{message}</p>}
        <a href="/">Return to the shop</a>
      </section>
    </StoreShell>
  );
}
