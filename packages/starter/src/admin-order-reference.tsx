import { useRouter } from "@tanstack/react-router";
import { useState } from "react";
import type { FormEvent } from "react";
import { z } from "zod";
import { checkoutCommand } from "./checkout-client.ts";

const resultSchema = z.object({ reference: z.string().max(120), revision: z.int().positive() });

export function AdminOrderReference({
  orderId,
  reference,
  revision,
  canEdit,
}: {
  orderId: string;
  reference?: string;
  revision?: number;
  canEdit: boolean;
}) {
  const router = useRouter();
  const [value, setValue] = useState(reference ?? "");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canEdit || !revision) {
      return;
    }
    setBusy(true);
    try {
      const result = await checkoutCommand(
        "tancommerceUpdateAdminOrderReference",
        {
          orderId,
          expectedRevision: revision,
          reference: value,
        },
        resultSchema,
      );
      setValue(result.reference);
      setMessage("Merchant reference saved.");
      await router.invalidate();
    } catch {
      setMessage(
        "Reference could not be saved. Refresh to check the current order and staff access.",
      );
    } finally {
      setBusy(false);
    }
  }
  if (!canEdit || !revision) {
    return reference ? <p>Merchant reference: {reference}</p> : null;
  }
  return (
    <form onSubmit={(event) => void save(event)}>
      <label>
        Merchant reference
        <input
          value={value}
          maxLength={120}
          onChange={(event) => setValue(event.currentTarget.value)}
        />
      </label>
      <button type="submit" disabled={busy}>
        {busy ? "Saving…" : "Save reference"}
      </button>
      <p role="status">{message}</p>
    </form>
  );
}
