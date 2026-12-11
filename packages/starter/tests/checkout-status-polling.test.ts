// @vitest-environment jsdom
import { createElement } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { useCheckoutStatusRefresh } from "../src/checkout-status-refresh.ts";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("checks immediately, repeats while pending, and stops after a bounded wait", async () => {
  vi.useFakeTimers();
  const refresh = vi.fn(async () => {});
  function Status({ payment }: { payment: "pending" | "paid" }) {
    const checking = useCheckoutStatusRefresh("checkout-1", payment, refresh);
    return createElement("p", null, checking ? "Confirming" : payment);
  }
  const view = render(createElement(Status, { payment: "pending" }));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(screen.getByText("Confirming")).toBeTruthy();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(20_000);
  });
  expect(refresh).toHaveBeenCalledTimes(10);
  expect(screen.getByText("pending")).toBeTruthy();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(20_000);
  });
  expect(refresh).toHaveBeenCalledTimes(10);
  view.rerender(createElement(Status, { payment: "paid" }));
  expect(screen.getByText("paid")).toBeTruthy();
});

it("stops checking when the payment resolves or the page unmounts", async () => {
  vi.useFakeTimers();
  const refresh = vi.fn(async () => {});
  function Status({ payment }: { payment: "pending" | "paid" }) {
    useCheckoutStatusRefresh("checkout-1", payment, refresh);
    return createElement("p", null, payment);
  }
  const view = render(createElement(Status, { payment: "pending" }));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  view.rerender(createElement(Status, { payment: "paid" }));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(20_000);
  });
  expect(refresh).toHaveBeenCalledTimes(1);
  view.unmount();
});
