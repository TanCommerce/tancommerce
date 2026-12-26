// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { AdminOrderFulfillment } from "../src/admin-order-fulfillment.tsx";

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

const props = {
  orderId: "order-1",
  userId: "staff-1",
  items: [{ variantId: "mug", quantity: 2 }],
  canRecord: true,
  onRecorded: async () => undefined,
};

it("retries the same fulfillment after an uncertain response and a remount", async () => {
  const fetchMock = vi
    .fn()
    .mockRejectedValueOnce(new Error("Connection lost"))
    .mockResolvedValueOnce({ ok: true, json: async () => ({ result: { status: "recorded" } }) });
  vi.stubGlobal("fetch", fetchMock);
  const view = render(<AdminOrderFulfillment {...props} />);
  await waitFor(() =>
    expect(screen.getByText<HTMLButtonElement>("Record fulfillment").disabled).toBe(false),
  );
  fireEvent.change(screen.getByLabelText("Product variant"), { target: { value: "mug" } });
  fireEvent.click(screen.getByText("Record fulfillment"));
  await screen.findByText("The result is unconfirmed. Retry the same request to reconcile it.");
  const firstBody = fetchMock.mock.calls[0][1].body;
  view.unmount();
  render(<AdminOrderFulfillment {...props} />);
  await screen.findByText("Retry same fulfillment");
  fireEvent.click(screen.getByText("Retry same fulfillment"));
  await screen.findByText("Fulfillment recorded.");
  expect(fetchMock.mock.calls[1][1].body).toBe(firstBody);
  expect(sessionStorage.length).toBe(0);
});

it("shows recorded quantities and hides the form without permission", () => {
  render(
    <AdminOrderFulfillment
      {...props}
      canRecord={false}
      records={[
        {
          requestId: "00000000-0000-4000-8000-000000000001",
          lines: [{ variantId: "mug", quantity: 1 }],
        },
      ]}
    />,
  );
  expect(screen.getByText("mug × 1")).toBeTruthy();
  expect(screen.queryByText("Record fulfillment")).toBeNull();
});

it("retries a void with the same identity after a lost response", async () => {
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
  const fetchMock = vi
    .fn()
    .mockRejectedValueOnce(new Error("Lost"))
    .mockResolvedValueOnce({ ok: true, json: async () => ({ result: { status: "voided" } }) });
  vi.stubGlobal("fetch", fetchMock);
  render(
    <AdminOrderFulfillment
      {...props}
      canRecord={false}
      canVoid
      records={[
        {
          requestId: "00000000-0000-4000-8000-000000000001",
          lines: [{ variantId: "mug", quantity: 1 }],
        },
      ]}
    />,
  );
  fireEvent.click(screen.getByText("Void local record"));
  await screen.findByText("Retry void");
  fireEvent.click(screen.getByText("Retry void"));
  await screen.findByText("Record voided.");
  expect(fetchMock.mock.calls[0][1].body).toBe(fetchMock.mock.calls[1][1].body);
  expect(confirm).toHaveBeenCalledTimes(1);
});
