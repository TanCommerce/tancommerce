// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { OrderWithdrawalForm } from "../src/order-withdrawal-form.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function fillForm() {
  fireEvent.change(screen.getByLabelText("First name"), { target: { value: "Ada" } });
  fireEvent.change(screen.getByLabelText("Last name"), { target: { value: "Example" } });
  fireEvent.change(screen.getByLabelText("Billing email", { exact: true }), {
    target: { value: "ada@example.test" },
  });
  fireEvent.change(screen.getByLabelText("Confirm billing email"), {
    target: { value: "ada@example.test" },
  });
  fireEvent.change(screen.getByLabelText("Order number"), { target: { value: "TC-123" } });
}

it("reviews a request before sending and retries with the same request ID", async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { message: "Unavailable" } }), { status: 503 }),
    )
    .mockResolvedValueOnce(new Response(JSON.stringify({ result: { received: true } })));
  vi.stubGlobal("fetch", request);
  vi.stubGlobal("crypto", { randomUUID: () => "11111111-1111-4111-8111-111111111111" });
  render(<OrderWithdrawalForm />);
  fillForm();
  fireEvent.change(screen.getByLabelText("Withdrawal scope"), { target: { value: "items" } });
  fireEvent.change(screen.getByLabelText("Additional details"), { target: { value: "One mug" } });
  fireEvent.click(screen.getByRole("button", { name: "Review request" }));
  expect(screen.getByText("One mug")).toBeTruthy();
  expect(request).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Confirm withdrawal request" }));
  await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
  fireEvent.click(screen.getByRole("button", { name: "Confirm withdrawal request" }));
  await waitFor(() => expect(screen.getByRole("status").textContent).toContain("received"));
  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.calls[0]).toEqual(request.mock.calls[1]);
});

it("lets shoppers correct details before submitting", () => {
  const request = vi.fn();
  vi.stubGlobal("fetch", request);
  render(<OrderWithdrawalForm />);
  fillForm();
  fireEvent.change(screen.getByLabelText("Confirm billing email"), {
    target: { value: "other@example.test" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Review request" }));
  expect(screen.getByRole("alert").textContent).toContain("match");
  expect(request).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("Confirm billing email"), {
    target: { value: "ada@example.test" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Review request" }));
  fireEvent.click(screen.getByRole("button", { name: "Edit details" }));
  expect(screen.getByLabelText("Order number")).toHaveProperty("value", "TC-123");
});
