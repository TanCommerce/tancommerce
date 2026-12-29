// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { AdminOrderDetailsEmail } from "../src/admin-order-details-email.tsx";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("confirms the recipient and retries the same email request after a network failure", async () => {
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(new Response(JSON.stringify({ result: { status: "already_queued" } })));
  render(<AdminOrderDetailsEmail orderId={"checkout-" + "a".repeat(64)} />);
  const button = screen.getByRole("button", { name: "Queue order details email" });
  expect(button).toHaveProperty("disabled", true);
  fireEvent.click(screen.getByRole("checkbox", { name: /recorded customer email/ }));
  fireEvent.click(button);
  await waitFor(() =>
    expect(screen.getByRole("status").textContent).toContain("could not be confirmed"),
  );
  fireEvent.click(screen.getByRole("button", { name: "Retry email request" }));
  await waitFor(() => expect(screen.getByRole("status").textContent).toContain("already queued"));
  expect(fetch.mock.calls[0]?.[1]?.body).toBe(fetch.mock.calls[1]?.[1]?.body);
});
