// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import { AdminBulkOrderDetails } from "../src/admin-bulk-order-details.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("retries an uncertain batch with the same request IDs", async () => {
  const fetch = vi.fn().mockRejectedValueOnce(new Error("offline"));
  fetch.mockImplementationOnce(async (_url: string, init: RequestInit) => {
    const input = z
      .object({ requests: z.array(z.object({ orderId: z.string(), requestId: z.uuid() })) })
      .parse(JSON.parse(String(init.body)));
    return Response.json({
      result: {
        results: input.requests.map((request) => ({ ...request, status: "already_queued" })),
      },
    });
  });
  vi.stubGlobal("fetch", fetch);
  render(<AdminBulkOrderDetails orders={[{ orderId: "order", orderNumber: "1001" }]} />);
  fireEvent.click(screen.getByLabelText("1001"));
  fireEvent.click(screen.getByLabelText("Confirm sending order details"));
  fireEvent.click(screen.getByRole("button", { name: "Queue selected emails" }));
  await waitFor(() => expect(screen.getByRole("status").textContent).toContain("unconfirmed"));
  fireEvent.click(screen.getByRole("button", { name: "Retry unconfirmed requests" }));
  await waitFor(() => expect(screen.getByRole("status").textContent).toContain("already queued"));
  expect(fetch.mock.calls[1][1].body).toBe(fetch.mock.calls[0][1].body);
});
