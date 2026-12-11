// @vitest-environment jsdom
import { createElement } from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";

vi.mock("../src/store-shell.tsx", () => ({
  StoreShell: ({ children }: { children: React.ReactNode }) => children,
}));

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

it("opens a recovery link navigated to in an already mounted recovery tab", async () => {
  const { Route } = await import("../src/routes/checkout.recovery.tsx");
  const Screen = Route.options.component;
  if (!Screen) {
    throw new Error("Recovery route has no component");
  }
  window.history.replaceState(null, "", "/checkout/recovery");
  render(createElement(Screen));
  await act(async () => {});
  expect(screen.getByRole("button", { name: "Send recovery link" })).toBeTruthy();
  window.location.hash = "test-recovery-token";
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Open recovered order" })).toBeTruthy(),
  );
  expect(window.location.hash).toBe("");
});
