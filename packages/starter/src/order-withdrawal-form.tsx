import { useRef, useState } from "react";
import { z } from "zod";
import { checkoutCommand } from "./checkout-client.ts";
import { Button } from "./components/ui/button.tsx";
import { Field, FieldLabel } from "./components/ui/field.tsx";

const resultSchema = z.object({ received: z.literal(true) });

export function OrderWithdrawalForm() {
  const [step, setStep] = useState<"edit" | "review" | "received">("edit");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [email, setEmail] = useState("");
  const [confirmEmail, setConfirmEmail] = useState("");
  const [orderNumber, setOrderNumber] = useState("");
  const [scope, setScope] = useState<"full" | "items">("full");
  const [details, setDetails] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const requestId = useRef<string | null>(null);

  async function submit() {
    if (busy) {
      return;
    }
    requestId.current ??= crypto.randomUUID();
    setBusy(true);
    setMessage("");
    try {
      await checkoutCommand(
        "tancommerceSubmitOrderWithdrawal",
        {
          requestId: requestId.current,
          firstName,
          lastName,
          email,
          confirmEmail,
          orderNumber,
          scope,
          details,
        },
        resultSchema,
      );
      setStep("received");
    } catch {
      setMessage("Your request could not be submitted. Please try again or contact the store.");
    } finally {
      setBusy(false);
    }
  }

  if (step === "received") {
    return <p role="status">Your withdrawal request has been received for review.</p>;
  }
  if (step === "review") {
    return (
      <section className="flex flex-col gap-4">
        <h2>Review your request</h2>
        <dl>
          <dt>Name</dt>
          <dd>
            {firstName} {lastName}
          </dd>
          <dt>Email</dt>
          <dd>{email}</dd>
          <dt>Order number</dt>
          <dd>{orderNumber}</dd>
          <dt>Withdrawal</dt>
          <dd>{scope === "full" ? "Full order" : "Specific items"}</dd>
          {details && (
            <>
              <dt>Additional details</dt>
              <dd>{details}</dd>
            </>
          )}
        </dl>
        {message && <p role="alert">{message}</p>}
        <div className="flex gap-3">
          <Button
            type="button"
            disabled={busy}
            onClick={() => {
              requestId.current = null;
              setStep("edit");
              setMessage("");
            }}
          >
            Edit details
          </Button>
          <Button type="button" disabled={busy} onClick={() => void submit()}>
            {busy ? "Submitting…" : "Confirm withdrawal request"}
          </Button>
        </div>
      </section>
    );
  }
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (email.trim().toLowerCase() !== confirmEmail.trim().toLowerCase()) {
          setMessage("Email addresses must match.");
          return;
        }
        if (scope === "items" && !details.trim()) {
          setMessage("Describe the items to withdraw.");
          return;
        }
        setMessage("");
        setStep("review");
      }}
    >
      <Field>
        <FieldLabel>
          First name
          <input
            required
            maxLength={100}
            value={firstName}
            onChange={(event) => setFirstName(event.currentTarget.value)}
          />
        </FieldLabel>
      </Field>
      <Field>
        <FieldLabel>
          Last name
          <input
            required
            maxLength={100}
            value={lastName}
            onChange={(event) => setLastName(event.currentTarget.value)}
          />
        </FieldLabel>
      </Field>
      <Field>
        <FieldLabel>
          Billing email
          <input
            required
            type="email"
            maxLength={254}
            value={email}
            onChange={(event) => setEmail(event.currentTarget.value)}
          />
        </FieldLabel>
      </Field>
      <Field>
        <FieldLabel>
          Confirm billing email
          <input
            required
            type="email"
            maxLength={254}
            value={confirmEmail}
            onChange={(event) => setConfirmEmail(event.currentTarget.value)}
          />
        </FieldLabel>
      </Field>
      <Field>
        <FieldLabel>
          Order number
          <input
            required
            maxLength={150}
            value={orderNumber}
            onChange={(event) => setOrderNumber(event.currentTarget.value)}
          />
        </FieldLabel>
      </Field>
      <Field>
        <FieldLabel>
          Withdrawal scope
          <select
            value={scope}
            onChange={(event) => setScope(event.currentTarget.value === "items" ? "items" : "full")}
          >
            <option value="full">Full order</option>
            <option value="items">Specific items</option>
          </select>
        </FieldLabel>
      </Field>
      <Field>
        <FieldLabel>
          Additional details
          <textarea
            maxLength={3000}
            required={scope === "items"}
            value={details}
            onChange={(event) => setDetails(event.currentTarget.value)}
          />
        </FieldLabel>
      </Field>
      {message && <p role="alert">{message}</p>}
      <Button type="submit">Review request</Button>
    </form>
  );
}
