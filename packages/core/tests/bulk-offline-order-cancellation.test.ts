import { CmsError } from "@tanstack/cms-core";
import { expect, it } from "vite-plus/test";
import {
  bulkOfflineCancellationInput,
  runBulkOfflineCancellation,
} from "../src/bulk-offline-order-cancellation.ts";

const id = (digit: string) => "checkout-" + digit.repeat(64);

it("reports each cancellation outcome without stopping the batch", async () => {
  const result = await runBulkOfflineCancellation(
    { orderIds: [id("1"), id("2"), id("3"), id("4")], confirmNoFundsReceived: true },
    async (orderId) => {
      if (orderId === id("1")) {
        throw new CmsError("Denied", "FORBIDDEN");
      }
      if (orderId === id("2")) {
        throw new CmsError("Ineligible", "CONFLICT");
      }
      if (orderId === id("3")) {
        throw new Error("Unavailable");
      }
      return { orderId, status: "cancelled" };
    },
  );
  expect(result.results.map((row) => row.status)).toEqual([
    "not_found",
    "ineligible",
    "unconfirmed",
    "cancelled",
  ]);
});

it("rejects duplicate, oversized and unconfirmed batches before cancelling", async () => {
  let calls = 0;
  for (const input of [
    { orderIds: [id("1"), id("1")], confirmNoFundsReceived: true },
    {
      orderIds: Array.from(
        { length: 26 },
        (_, index) => "checkout-" + index.toString(16).padStart(64, "0"),
      ),
      confirmNoFundsReceived: true,
    },
  ]) {
    await expect(
      runBulkOfflineCancellation({ ...input, confirmNoFundsReceived: true as const }, async () => {
        calls++;
        return { orderId: id("1"), status: "cancelled" };
      }),
    ).rejects.toThrow();
  }
  expect(
    bulkOfflineCancellationInput.safeParse({ orderIds: [id("1")], confirmNoFundsReceived: false })
      .success,
  ).toBe(false);
  expect(calls).toBe(0);
});
