import { getStorage } from "@tanstack/cms-core/server";
import { storeSettingsCollection } from "./collections/index.ts";
import { ORDER_RETENTION_ID, orderRetentionFromRecord } from "./order-retention.ts";

/** Read the private policy from a trusted host worker. */
export async function loadOrderRetentionPolicy() {
  const storage = await getStorage();
  return orderRetentionFromRecord(
    await storage.getDocument(storeSettingsCollection.name, ORDER_RETENTION_ID),
  ).policy;
}
