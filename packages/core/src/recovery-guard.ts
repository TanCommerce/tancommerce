import { CmsError } from "@tanstack/cms-core";
import type { StorageOps } from "@tanstack/cms-core/storage";

/** The host locks its staff grant and marketplace mapping for the duration of the transaction. */
export type RecoveryGuard = (
  transaction: StorageOps,
  checkoutId: string,
) => boolean | Promise<boolean>;

export async function requireRecoveryGuard(
  guard: RecoveryGuard | undefined,
  tx: StorageOps,
  checkoutId: string,
) {
  if (!guard) {
    return;
  }
  let allowed: boolean;
  try {
    allowed = (await guard(tx, checkoutId)) === true;
  } catch {
    throw new CmsError("Marketplace recovery authorization is unavailable.", "INTERNAL");
  }
  if (!allowed) {
    throw new CmsError("Recovery target not found.", "NOT_FOUND");
  }
}
