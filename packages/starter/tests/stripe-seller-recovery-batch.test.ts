import { expect, it, vi } from "vite-plus/test";
import { recordSandboxSellerRecoveryBatch } from "../scripts/stripe-seller-recovery-batch.mts";
import type { SandboxSellerRecoveryAllocation } from "../scripts/stripe-seller-recovery-batch.mts";

it("records both positive seller allocations and counts idempotent replays", async () => {
  const recover = vi.fn(async (_allocation: SandboxSellerRecoveryAllocation) => ({
    status: "recorded" as const,
    duplicate: true,
  }));
  const result = await recordSandboxSellerRecoveryBatch(
    [
      { sellerId: "seller-a", recovery: 4500 },
      { sellerId: "seller-b", recovery: 4500 },
    ],
    recover,
  );

  expect(result).toEqual({ sellerCount: 2, amount: 9000, duplicateCount: 2 });
  expect(recover.mock.calls.map(([allocation]) => allocation.sellerId)).toEqual([
    "seller-a",
    "seller-b",
  ]);
});

it("rejects invalid batches before making a provider recovery call", async () => {
  const recover = vi.fn(async (_allocation: SandboxSellerRecoveryAllocation) => ({
    status: "recorded" as const,
    duplicate: false,
  }));

  await expect(
    recordSandboxSellerRecoveryBatch(
      [
        { sellerId: "seller-a", recovery: 4500 },
        { sellerId: "seller-a", recovery: 4500 },
      ],
      recover,
    ),
  ).rejects.toThrow("Seller recovery allocations are invalid.");
  await expect(recordSandboxSellerRecoveryBatch([], recover)).rejects.toThrow(
    "Seller recovery allocations are invalid.",
  );
  expect(recover).not.toHaveBeenCalled();
});

it("does not report a batch complete when a later seller recovery fails", async () => {
  const recover = vi
    .fn(async (_allocation: SandboxSellerRecoveryAllocation) => ({
      status: "recorded" as const,
      duplicate: false,
    }))
    .mockResolvedValueOnce({ status: "recorded" as const, duplicate: true })
    .mockRejectedValueOnce(new Error("provider reversal unavailable"));

  await expect(
    recordSandboxSellerRecoveryBatch(
      [
        { sellerId: "seller-a", recovery: 4500 },
        { sellerId: "seller-b", recovery: 4500 },
      ],
      recover,
    ),
  ).rejects.toThrow("provider reversal unavailable");
  expect(recover).toHaveBeenCalledTimes(2);
});
