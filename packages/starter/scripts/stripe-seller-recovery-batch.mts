export type SandboxSellerRecoveryAllocation = Readonly<{
  sellerId: string;
  recovery: number;
}>;

export type SandboxSellerRecoveryRecordResult = Readonly<{
  status: "recorded";
  duplicate: boolean;
}>;

/** Complete every positive seller allocation before reporting a recovery batch as recorded. */
export async function recordSandboxSellerRecoveryBatch(
  allocations: ReadonlyArray<SandboxSellerRecoveryAllocation>,
  recover: (
    allocation: SandboxSellerRecoveryAllocation,
  ) => Promise<SandboxSellerRecoveryRecordResult>,
) {
  const selected = allocations.filter(({ recovery }) => recovery > 0);
  const sellerIds = new Set(selected.map(({ sellerId }) => sellerId));
  if (
    selected.length === 0 ||
    sellerIds.size !== selected.length ||
    selected.some(
      ({ sellerId, recovery }) =>
        !sellerId || sellerId.length > 256 || !Number.isSafeInteger(recovery) || recovery <= 0,
    )
  ) {
    throw new TypeError("Seller recovery allocations are invalid.");
  }

  let amount = 0;
  let duplicateCount = 0;
  for (const allocation of selected) {
    const recorded = await recover(allocation);
    if (recorded.status !== "recorded") {
      throw new Error("A seller recovery allocation was not recorded.");
    }
    amount += allocation.recovery;
    if (!Number.isSafeInteger(amount)) {
      throw new RangeError("Seller recovery total exceeds the supported amount.");
    }
    duplicateCount += Number(recorded.duplicate);
  }

  return { sellerCount: selected.length, amount, duplicateCount };
}
