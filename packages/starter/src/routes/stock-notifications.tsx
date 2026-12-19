import { useState, useSyncExternalStore } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { Button } from "../components/ui/button.tsx";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "../components/ui/card.tsx";
import { StoreShell } from "../store-shell.tsx";

export const Route = createFileRoute("/stock-notifications")({
  component: StockNotificationAction,
});

function subscribeToStockLink(callback: () => void) {
  window.addEventListener("hashchange", callback);
  window.addEventListener("popstate", callback);
  return () => {
    window.removeEventListener("hashchange", callback);
    window.removeEventListener("popstate", callback);
  };
}

function stockLinkSnapshot() {
  const url = new URL(window.location.href);
  const action = url.searchParams.get("action");
  const token = url.hash.slice(1);
  return (action === "confirm" || action === "unsubscribe") && /^[A-Za-z0-9_-]{40,100}$/.test(token)
    ? `${action}:${token}`
    : "";
}

function StockNotificationAction() {
  const link = useSyncExternalStore(subscribeToStockLink, stockLinkSnapshot, () => "");
  const separator = link.indexOf(":");
  const actionValue = separator < 0 ? "" : link.slice(0, separator);
  const action = actionValue === "confirm" || actionValue === "unsubscribe" ? actionValue : null;
  const token = separator < 0 ? "" : link.slice(separator + 1);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [complete, setComplete] = useState(false);

  async function submitAction() {
    if (!action || !token) {
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/cms/v1/ops/tancommerceActOnStockNotification", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action, token }),
      });
      if (!response.ok) {
        throw new Error("unavailable");
      }
      setMessage(
        action === "confirm"
          ? "Your email is confirmed. We’ll notify you when this item is available."
          : "You have been unsubscribed from this stock notification.",
      );
      setComplete(true);
    } catch {
      setMessage("This stock notification link is unavailable or has expired.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <StoreShell products={[]}>
      <main className="mx-auto max-w-xl px-4 py-16">
        <Card>
          <CardHeader>
            <CardTitle>Stock notification</CardTitle>
            <CardDescription>
              {!action
                ? "This stock notification link is unavailable."
                : action === "confirm"
                  ? "Confirm that you want an email when this item is back in stock."
                  : action === "unsubscribe"
                    ? "Stop emails about this stock notification."
                    : "Manage your stock notification."}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col items-start gap-4">
            {action && !complete && (
              <Button type="button" disabled={busy} onClick={() => void submitAction()}>
                {busy ? "Saving…" : action === "confirm" ? "Confirm notification" : "Unsubscribe"}
              </Button>
            )}
            {message && (
              <p role="status" className="m-0 text-sm text-muted-foreground">
                {message}
              </p>
            )}
          </CardContent>
        </Card>
      </main>
    </StoreShell>
  );
}
