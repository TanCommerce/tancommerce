// @vitest-environment jsdom
import { createElement } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { useCheckoutStatusRefresh } from "../src/checkout-status-refresh.ts";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("does not poll a completed order when no payment was required", async () => {
  vi.useFakeTimers();
  const refresh = vi.fn(async () => {});
  function Status() {
    const checking = useCheckoutStatusRefresh("checkout-1", "no_payment_required", refresh);
    return createElement("p", null, checking ? "Confirming" : "No payment required");
  }
  render(createElement(Status));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(20_000);
  });

  expect(refresh).not.toHaveBeenCalled();
  expect(screen.getByText("No payment required")).toBeTruthy();
});
