import { useState } from "react";
import { z } from "zod";
import { checkoutCommand } from "./checkout-client.ts";
import { Button } from "./components/ui/button.tsx";
import { Input } from "./components/ui/input.tsx";

const updated = z.object({ updated: z.literal(true) });

export function CartReminderConsent() {
  const [email, setEmail] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  async function update(optIn: boolean) {
    setBusy(true);
    try {
      await checkoutCommand(
        "tancommerceSetAbandonedCartConsent",
        optIn ? { optIn, email } : { optIn },
        updated,
      );
      setMessage(optIn ? "Reminder preference saved for this cart." : "Cart reminder turned off.");
    } catch {
      setMessage("The reminder preference could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="cart-reminder-title">
      <h2 id="cart-reminder-title">Cart reminder</h2>
      <label htmlFor="cart-reminder-email">Email for a one-time cart reminder</label>
      <Input
        id="cart-reminder-email"
        type="email"
        autoComplete="email"
        value={email}
        onChange={(event) => setEmail(event.currentTarget.value)}
      />
      <Button
        type="button"
        variant="outline"
        disabled={busy || !z.email().safeParse(email).success}
        onClick={() => void update(true)}
      >
        Email me a reminder
      </Button>
      <Button type="button" variant="ghost" disabled={busy} onClick={() => void update(false)}>
        Turn off reminder
      </Button>
      <p role="status">{message}</p>
    </section>
  );
}
