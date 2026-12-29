import { createHash } from "node:crypto";
import { commitDocument, systemContext } from "@tanstack/cms-core/server";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { downloadGrantCollection } from "./collections/index.ts";
import { checkoutDownloadSnapshotSchema } from "./download-settings.ts";

const context = systemContext("issue order-linked digital download entitlements");

export function downloadGrantId(orderId: string, variantId: string, assetId: string) {
  const digest = createHash("sha256")
    .update(JSON.stringify([orderId, variantId, assetId]))
    .digest("hex");
  return `download-${digest}`;
}

/** Persist idempotent grants inside the same transaction that commits the paid order. */
export async function issueDownloadGrants(
  transaction: StorageOps,
  orderId: string,
  snapshots: ReadonlyArray<unknown>,
  now = Date.now(),
) {
  const parsed = z.array(checkoutDownloadSnapshotSchema).max(100).safeParse(snapshots);
  if (
    !parsed.success ||
    !/^checkout-[a-f0-9]{64}$/.test(orderId) ||
    parsed.data?.reduce((count, line) => count + line.files.length, 0) > 100
  ) {
    throw new Error("The digital download order snapshot is invalid.");
  }
  const issued: Array<string> = [];
  for (const snapshot of parsed.data) {
    for (const file of snapshot.files) {
      const id = downloadGrantId(orderId, snapshot.variantId, file.assetId);
      const existing = await transaction.getDocument(downloadGrantCollection.name, id);
      const expiresAt =
        snapshot.expiryDays > 0
          ? new Date(now + snapshot.expiryDays * 86_400_000).toISOString()
          : undefined;
      if (existing) {
        const same =
          !existing.deletedAt &&
          existing.doc.order === orderId &&
          existing.doc.productId === snapshot.productId &&
          existing.doc.variantId === snapshot.variantId &&
          existing.doc.assetId === file.assetId &&
          existing.doc.fileName === file.name &&
          existing.doc.downloadLimit === snapshot.downloadLimit;
        if (!same) {
          throw new Error("The existing digital download grant does not match its order.");
        }
        issued.push(id);
        continue;
      }
      await commitDocument(
        downloadGrantCollection.name,
        id,
        {
          order: orderId,
          productId: snapshot.productId,
          variantId: snapshot.variantId,
          assetId: file.assetId,
          fileName: file.name,
          ...(expiresAt ? { expiresAt } : null),
          downloadLimit: snapshot.downloadLimit,
          downloadCount: 0,
          published: false,
        },
        {
          ctx: context,
          actor: "tancommerce-download-grant",
          expectedRevision: 0,
          expectedPendingVersion: 0,
        },
      );
      issued.push(id);
    }
  }
  return issued;
}
