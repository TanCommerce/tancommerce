import { useEffect, useState } from "react";

const intervalMs = 2000;
const maxChecks = 10;

export function useCheckoutStatusRefresh(
  checkoutId: string | undefined,
  paymentStatus: "pending" | "paid" | "failed" | "expired" | "no_payment_required" | undefined,
  refresh: () => Promise<void>,
) {
  const [completedId, setCompletedId] = useState<string>();
  const checking = Boolean(checkoutId && paymentStatus === "pending" && completedId !== checkoutId);

  useEffect(() => {
    if (!checkoutId || paymentStatus !== "pending" || completedId === checkoutId) {
      return;
    }
    let cancelled = false;
    let attempts = 0;
    let timer: ReturnType<typeof setTimeout>;
    async function check() {
      attempts += 1;
      try {
        await refresh();
      } catch {
        // Keep the last confirmed status and allow another check within the limit.
      }
      if (cancelled) {
        return;
      }
      if (attempts >= maxChecks) {
        setCompletedId(checkoutId);
      } else {
        timer = setTimeout(() => void check(), intervalMs);
      }
    }
    timer = setTimeout(() => void check(), 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [checkoutId, paymentStatus, refresh, completedId]);
  return checking;
}
