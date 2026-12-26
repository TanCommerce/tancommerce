import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import { commitDocument, getStorage, systemContext } from "@tanstack/cms-core/server";
import type { IndexedDocumentRecord } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { storeSettingsCollection } from "./collections/index.ts";
import {
  readSellingCountries,
  STORE_SELLING_COUNTRIES_ID,
  STORE_SELLING_COUNTRIES_KEY,
  sellingCountriesSchema,
} from "./store-selling-countries.ts";

const readInput = z.strictObject({});
const saveInput = z.strictObject({
  policy: sellingCountriesSchema,
  expectedVersion: z.string().regex(/^(0|[1-9]\d{0,15})$/),
});
const writeContext = systemContext("save authorized private store selling countries");
type StoreRecord = Pick<IndexedDocumentRecord, "doc" | "deletedAt"> | null;

function revisionOf(record: StoreRecord) {
  if (!record) {
    return 0;
  }
  const revision = z.int().nonnegative().safe().safeParse(record.doc._revision);
  if (!revision.success || record.deletedAt) {
    throw new CmsError("Store selling countries configuration is invalid.", "CONFLICT");
  }
  return revision.data;
}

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
      "Store selling countries requires an authenticated CMS staff session.",
      "FORBIDDEN",
    );
  }
  const { assertCollectionAccess } = await import("@tanstack/cms-core/server");
  assertCollectionAccess(session, storeSettingsCollection.name, action);
  return session.user.id;
}

function settings(record: StoreRecord) {
  return { ...readSellingCountries(record), version: String(revisionOf(record)) };
}

export function sellingCountriesOps() {
  return [
    defineOp({
      name: "tancommerceGetSellingCountriesSettings",
      method: "GET",
      access: "public",
      description: "Read selling country settings as CMS staff.",
      input: readInput,
      async run(_input, context) {
        await requireStaff(context, "read");
        const storage = await getStorage();
        return settings(
          await storage.getDocument(storeSettingsCollection.name, STORE_SELLING_COUNTRIES_ID),
        );
      },
    }),
    defineOp({
      name: "tancommerceSaveSellingCountriesSettings",
      method: "POST",
      access: "public",
      description: "Save selling country settings as CMS staff.",
      input: saveInput,
      async run(input, context) {
        const actor = await requireStaff(context, "update");
        const storage = await getStorage();
        if (
          storage.readOnly ||
          storage.transactionMode === "batch" ||
          storage.transactionMode === "composite"
        ) {
          throw new CmsError(
            "Store selling countries requires writable atomic storage.",
            "NOT_CONFIGURED",
          );
        }
        return storage.transaction(async (transaction) => {
          if (!transaction.lockCollection) {
            throw new CmsError(
              "Store selling countries requires collection locks.",
              "NOT_CONFIGURED",
            );
          }
          await transaction.lockCollection(storeSettingsCollection.name);
          const current = await transaction.getDocument(
            storeSettingsCollection.name,
            STORE_SELLING_COUNTRIES_ID,
          );
          if (settings(current).version !== input.expectedVersion) {
            throw new CmsError(
              "Store selling countries changed. Reload and try again.",
              "CONFLICT",
            );
          }
          await commitDocument(
            storeSettingsCollection.name,
            STORE_SELLING_COUNTRIES_ID,
            {
              key: STORE_SELLING_COUNTRIES_KEY,
              valueJson: JSON.stringify(input.policy),
              published: false,
            },
            {
              actor,
              expectedRevision: revisionOf(current),
              expectedPendingVersion: 0,
              ctx: writeContext,
            },
          );
          const saved = await transaction.getDocument(
            storeSettingsCollection.name,
            STORE_SELLING_COUNTRIES_ID,
          );
          if (!saved || saved.deletedAt) {
            throw new CmsError("Store selling countries could not be saved safely.", "CONFLICT");
          }
          return settings(saved);
        });
      },
    }),
  ] as const;
}
