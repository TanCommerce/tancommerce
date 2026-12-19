import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import { commitDocument, getStorage, systemContext } from "@tanstack/cms-core/server";
import { z } from "zod";
import { storeSettingsCollection } from "./collections/index.ts";
import {
  loadStoreStockHoldSettings,
  storeStockHoldSettingsFromRecord,
} from "./stock-hold-settings.ts";
import {
  canRepresentStockHoldExpiry,
  stockHoldSettingsSchema,
  STORE_STOCK_HOLD_SETTING_ID,
  STORE_STOCK_HOLD_SETTING_KEY,
} from "./stock-hold-schema.ts";

const readInput = z.strictObject({});
const saveInput = stockHoldSettingsSchema.extend({ expectedRevision: z.int().nonnegative() });
const writeContext = systemContext("save authorized private stock hold settings");

async function requireStaff(context: CmsOpContext, action: "read" | "update") {
  const { request, session } = context;
  if (
    !request ||
    !["api", "human"].includes(context.actor) ||
    session.agent ||
    !session.isAuthenticated ||
    !session.user?.id ||
    !session.role ||
    session.scope?.apiKeyId ||
    session.scope?.collections
  ) {
    throw new CmsError(
      "Stock hold settings require an authenticated CMS staff session.",
      "FORBIDDEN",
    );
  }
  const { assertCollectionAccess } = await import("@tanstack/cms-core/server");
  assertCollectionAccess(session, storeSettingsCollection.name, action);
  return session.user.id;
}

export function stockHoldSettingsOps() {
  return [
    defineOp({
      name: "tancommerceGetStockHoldSettings",
      method: "GET",
      access: "public",
      description: "Read the private store-wide stock reservation duration as CMS staff.",
      input: readInput,
      async run(_input, context) {
        await requireStaff(context, "read");
        return loadStoreStockHoldSettings();
      },
    }),
    defineOp({
      name: "tancommerceSaveStockHoldSettings",
      method: "POST",
      access: "public",
      description: "Save the private store-wide stock reservation duration as CMS staff.",
      input: saveInput,
      async run(input, context) {
        const actor = await requireStaff(context, "update");
        if (!canRepresentStockHoldExpiry(input.holdStockMinutes)) {
          throw new CmsError(
            "The stock hold duration is outside the supported date range.",
            "VALIDATION_FAILED",
          );
        }
        const storage = await getStorage();
        if (
          storage.readOnly ||
          storage.transactionMode === "batch" ||
          storage.transactionMode === "composite"
        ) {
          throw new CmsError(
            "Stock hold settings require writable atomic storage.",
            "NOT_CONFIGURED",
          );
        }
        return storage.transaction(async (transaction) => {
          if (!transaction.lockCollection) {
            throw new CmsError("Stock hold settings require collection locks.", "NOT_CONFIGURED");
          }
          await transaction.lockCollection(storeSettingsCollection.name);
          const current = await transaction.getDocument(
            storeSettingsCollection.name,
            STORE_STOCK_HOLD_SETTING_ID,
          );
          const currentSettings = storeStockHoldSettingsFromRecord(current);
          if (currentSettings.revision !== input.expectedRevision) {
            throw new CmsError("Stock hold settings changed. Reload and try again.", "CONFLICT");
          }
          const { expectedRevision: _expectedRevision, ...settings } = input;
          try {
            await commitDocument(
              storeSettingsCollection.name,
              STORE_STOCK_HOLD_SETTING_ID,
              {
                key: STORE_STOCK_HOLD_SETTING_KEY,
                valueJson: JSON.stringify(settings),
                published: false,
              },
              {
                actor,
                expectedRevision: currentSettings.revision,
                expectedPendingVersion: 0,
                ctx: writeContext,
              },
            );
          } catch {
            throw new CmsError("Stock hold settings could not be saved safely.", "CONFLICT");
          }
          return storeStockHoldSettingsFromRecord(
            await transaction.getDocument(
              storeSettingsCollection.name,
              STORE_STOCK_HOLD_SETTING_ID,
            ),
          );
        });
      },
    }),
  ] as const;
}
