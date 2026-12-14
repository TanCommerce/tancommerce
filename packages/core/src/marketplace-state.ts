import type { StorageAdapter } from "@tanstack/cms-core/server";
import { z } from "zod";

type Document = NonNullable<Awaited<ReturnType<StorageAdapter["getDocument"]>>>["doc"];
const empty = z.strictObject({});
function hasValue(value: unknown) {
  return value !== undefined && value !== null && !empty.safeParse(value).success;
}

/** Any persisted marketplace state must not be bypassed by a single-merchant payment path. */
export function hasMarketplaceState(doc: Document) {
  return (
    (doc.marketplaceEnabled !== undefined &&
      doc.marketplaceEnabled !== null &&
      doc.marketplaceEnabled !== false) ||
    hasValue(doc.marketplaceAllocation) ||
    hasValue(doc.marketplaceRouting)
  );
}
