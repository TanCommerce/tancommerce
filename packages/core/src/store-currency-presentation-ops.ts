import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import { commitDocument, getStorage, systemContext } from "@tanstack/cms-core/server";
import { z } from "zod";
import { storeSettingsCollection } from "./collections/index.ts";
import {
  currencyPresentationSchema,
  STORE_CURRENCY_PRESENTATION_ID,
  STORE_CURRENCY_PRESENTATION_KEY,
} from "./currency-presentation.ts";
import {
  currencyPresentationFromRecord,
  loadCurrencyPresentation,
} from "./store-currency-presentation.ts";

const writeContext = systemContext("save authorized store currency presentation");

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
      "Currency settings require an authenticated CMS staff session.",
      "FORBIDDEN",
    );
  }
  const { assertCollectionAccess } = await import("@tanstack/cms-core/server");
  assertCollectionAccess(session, storeSettingsCollection.name, action);
  return session.user.id;
}

export function storeCurrencyPresentationOps() {
  return [
    defineOp({
      name: "tancommerceGetCurrencyPresentation",
      method: "GET",
      access: "public",
      description: "Read public currency display preferences.",
      input: z.strictObject({}),
      async run() {
        return (await loadCurrencyPresentation()).settings;
      },
    }),
    defineOp({
      name: "tancommerceGetCurrencyPresentationSettings",
      method: "GET",
      access: "public",
      description: "Read currency display settings as CMS staff.",
      input: z.strictObject({}),
      async run(_input, context) {
        await requireStaff(context, "read");
        return loadCurrencyPresentation();
      },
    }),
    defineOp({
      name: "tancommerceSaveCurrencyPresentationSettings",
      method: "POST",
      access: "public",
      description: "Save currency display settings as CMS staff.",
      input: z.strictObject({
        settings: currencyPresentationSchema,
        expectedVersion: z.string().regex(/^(0|[1-9]\d{0,15})$/),
      }),
      async run(input, context) {
        const actor = await requireStaff(context, "update");
        const storage = await getStorage();
        if (
          storage.readOnly ||
          storage.transactionMode === "batch" ||
          storage.transactionMode === "composite"
        ) {
          throw new CmsError(
            "Currency settings require writable atomic storage.",
            "NOT_CONFIGURED",
          );
        }
        return storage.transaction(async (tx) => {
          if (!tx.lockCollection) {
            throw new CmsError("Currency settings require collection locks.", "NOT_CONFIGURED");
          }
          await tx.lockCollection(storeSettingsCollection.name);
          const current = currencyPresentationFromRecord(
            await tx.getDocument(storeSettingsCollection.name, STORE_CURRENCY_PRESENTATION_ID),
          );
          if (current.version !== input.expectedVersion) {
            throw new CmsError("Currency settings changed. Reload and try again.", "CONFLICT");
          }
          await commitDocument(
            storeSettingsCollection.name,
            STORE_CURRENCY_PRESENTATION_ID,
            {
              key: STORE_CURRENCY_PRESENTATION_KEY,
              valueJson: JSON.stringify(input.settings),
              published: false,
            },
            {
              actor,
              expectedRevision: Number(current.version),
              expectedPendingVersion: 0,
              ctx: writeContext,
            },
          );
          const saved = await tx.getDocument(
            storeSettingsCollection.name,
            STORE_CURRENCY_PRESENTATION_ID,
          );
          if (!saved || saved.deletedAt) {
            throw new CmsError("Currency settings could not be saved safely.", "CONFLICT");
          }
          return currencyPresentationFromRecord(saved);
        });
      },
    }),
  ] as const;
}
