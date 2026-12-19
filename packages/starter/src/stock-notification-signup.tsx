import { useState } from "react";
import { Button } from "./components/ui/button.tsx";
import { Input } from "./components/ui/input.tsx";
import { Field, FieldLabel } from "./components/ui/field.tsx";

export function StockNotificationSignup({
  variantId,
  enabled,
}: {
  variantId: string;
  enabled: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  if (!enabled) {
    return null;
  }

  return (
    <form
      className="flex w-full max-w-sm flex-col items-start gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const email = new FormData(form).get("email");
        if (typeof email !== "string") {
          return;
        }
        setBusy(true);
        setMessage("");
        void fetch("/api/cms/v1/ops/tancommerceRequestStockNotification", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ variantId, email }),
        })
          .then((response) => {
            if (!response.ok) {
              throw new Error("unavailable");
            }
            setMessage("Check your inbox to confirm this notification.");
            form.reset();
          })
          .catch(() =>
            setMessage("This notification could not be requested. Please try again later."),
          )
          .finally(() => setBusy(false));
      }}
    >
      <Field className="w-full">
        <FieldLabel htmlFor={`stock-email-${variantId}`}>Email for a stock alert</FieldLabel>
        <Input
          id={`stock-email-${variantId}`}
          name="email"
          type="email"
          autoComplete="email"
          maxLength={254}
          required
        />
      </Field>
      <Button type="submit" disabled={busy}>
        {busy ? "Sending…" : "Email me when available"}
      </Button>
      {message && (
        <p role="status" className="text-sm text-muted-foreground">
          {message}
        </p>
      )}
    </form>
  );
}
