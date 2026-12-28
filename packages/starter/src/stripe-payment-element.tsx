import { loadStripe } from "@stripe/stripe-js/pure";
import type {
  StripeCheckoutExpressCheckoutElement,
  StripeCheckoutLoadActionsSuccess,
  StripeExpressCheckoutElementConfirmEvent,
  StripePaymentElement,
} from "@stripe/stripe-js";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { FormEvent } from "react";
import { z } from "zod";
import { Button } from "./components/ui/button.tsx";

export const paymentElementHandoff = z.object({
  publishableKey: z.string().regex(/^pk_(test|live)_[a-zA-Z0-9]+$/),
  clientSecret: z.string().min(1),
  returnUrl: z.url(),
  amount: z.int().positive(),
  currency: z.string().regex(/^[A-Z]{3}$/),
});

export function StripePaymentElementForm({
  payment,
  email,
  onConfirmed,
}: {
  payment: z.infer<typeof paymentElementHandoff>;
  email?: string;
  onConfirmed?: () => void;
}) {
  const paymentTarget = useRef<HTMLDivElement>(null);
  const walletTarget = useRef<HTMLDivElement>(null);
  const actionsRef = useRef<StripeCheckoutLoadActionsSuccess>(null);
  const submitting = useRef(false);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const { publishableKey, clientSecret, returnUrl } = payment;

  async function pay(event?: StripeExpressCheckoutElementConfirmEvent) {
    const actions = actionsRef.current;
    if (!actions || submitting.current) {
      event?.paymentFailed();
      return;
    }
    submitting.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await actions.confirm({
        email: actions.getSession().email ? undefined : email || undefined,
        redirect: "if_required",
        returnUrl,
        expressCheckoutConfirmEvent: event,
      });
      if (result.type === "error") {
        event?.paymentFailed();
        setError(result.error.message);
      } else {
        if (onConfirmed) {
          onConfirmed();
        } else {
          window.location.assign(returnUrl);
        }
        return;
      }
    } catch {
      event?.paymentFailed();
      setError("Payment could not be confirmed. Check your payment details and try again.");
    }
    submitting.current = false;
    setBusy(false);
  }

  const confirmWallet = useEffectEvent((event: StripeExpressCheckoutElementConfirmEvent) => {
    void pay(event);
  });
  useEffect(() => {
    let stopped = false;
    let card: StripePaymentElement | undefined;
    let wallets: StripeCheckoutExpressCheckoutElement | undefined;
    async function mount() {
      try {
        if (new URL(returnUrl).origin !== window.location.origin) {
          throw new Error("Unexpected payment return origin");
        }
        const stripe = await loadStripe(publishableKey);
        if (stopped) {
          return;
        }
        if (!stripe || !paymentTarget.current || !walletTarget.current) {
          throw new Error("Stripe could not be initialized");
        }
        const checkout = stripe.initCheckoutElementsSdk({ clientSecret });
        const loaded = await checkout.loadActions();
        if (stopped) {
          return;
        }
        if (loaded.type === "error") {
          throw new Error("Stripe checkout could not be loaded");
        }
        actionsRef.current = loaded.actions;
        card = checkout.createPaymentElement();
        card.on("ready", () => setReady(true));
        card.on("loaderror", () => {
          setReady(false);
          setError("The payment form could not be loaded. Try loading it again.");
        });
        card.mount(paymentTarget.current);
        try {
          wallets = checkout.createExpressCheckoutElement();
          wallets.on("confirm", (event) => confirmWallet(event));
          wallets.mount(walletTarget.current);
        } catch {
          wallets?.destroy();
          wallets = undefined;
        }
      } catch {
        if (!stopped) {
          setError("The payment form could not be loaded. Try loading it again.");
        }
      }
    }
    void mount();
    return () => {
      stopped = true;
      actionsRef.current = null;
      card?.destroy();
      wallets?.destroy();
    };
  }, [attempt, clientSecret, publishableKey, returnUrl]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void pay();
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={submit}>
      <div ref={walletTarget} />
      <div ref={paymentTarget} />
      {!ready && !error && <p role="status">Loading secure payment…</p>}
      {error && <p role="alert">{error}</p>}
      {!ready && error ? (
        <Button
          type="button"
          onClick={() => {
            setError("");
            setAttempt(attempt + 1);
          }}
        >
          Retry loading payment
        </Button>
      ) : (
        <Button type="submit" disabled={!ready || busy}>
          {busy ? "Confirming payment…" : "Pay now"}
        </Button>
      )}
    </form>
  );
}
