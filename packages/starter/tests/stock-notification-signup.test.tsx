// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { StockNotificationSignup } from "../src/stock-notification-signup.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("hides the sign-up form until the host configures stock notifications", () => {
  const { container } = render(<StockNotificationSignup variantId="sand" enabled={false} />);
  expect(container.textContent).toBe("");
});

it("requests an email link without exposing whether an address already subscribed", async () => {
  const request = vi.fn(
    async () => new Response(JSON.stringify({ result: { status: "accepted" } })),
  );
  vi.stubGlobal("fetch", request);
  render(<StockNotificationSignup variantId="sand" enabled />);
  fireEvent.change(screen.getByLabelText("Email for a stock alert"), {
    target: { value: "shopper@example.test" },
  });
  const form = screen.getByLabelText("Email for a stock alert").closest("form");
  if (!form) {
    throw new Error("The stock-notification form is missing.");
  }
  fireEvent.submit(form);

  await waitFor(() => expect(screen.getByRole("status").textContent).toContain("Check your inbox"));
  expect(request).toHaveBeenCalledWith(
    "/api/cms/v1/ops/tancommerceRequestStockNotification",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ variantId: "sand", email: "shopper@example.test" }),
    }),
  );
});
