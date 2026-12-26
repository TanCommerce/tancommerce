import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import { commitDocument, getStorage, systemContext } from "@tanstack/cms-core/server";
import type { IndexedDocumentRecord } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { storeSettingsCollection } from "./collections/index.ts";
import {
  readStoreProfile,
  STORE_PROFILE_ID,
  STORE_PROFILE_KEY,
  storeProfileName,
} from "./store-profile.ts";

const readInput = z.strictObject({});
const saveInput = z.strictObject({
  name: storeProfileName,
  expectedVersion: z.string().regex(/^(0|[1-9]\d{0,15})$/),
});
const writeContext = systemContext("save authorized private store profile");
type StoreRecord = Pick<IndexedDocumentRecord, "doc" | "deletedAt"> | null;

function revisionOf(record: StoreRecord) {
  if (!record) {
    return 0;
  }
  const revision = z.int().nonnegative().safe().safeParse(record.doc._revision);
  if (!revision.success || record.deletedAt) {
    throw new CmsError("Store profile configuration is invalid.", "CONFLICT");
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
    throw new CmsError("Store profile requires an authenticated CMS staff session.", "FORBIDDEN");
  }
  const { assertCollectionAccess } = await import("@tanstack/cms-core/server");
  assertCollectionAccess(session, storeSettingsCollection.name, action);
  return session.user.id;
}

function settings(record: StoreRecord) {
  return { ...readStoreProfile(record), version: String(revisionOf(record)) };
}

export function storeProfileOps() {
  return [
    defineOp({
      name: "tancommerceGetStoreProfile",
      method: "GET",
      access: "public",
      description: "Read the public store display name.",
      input: readInput,
      async run() {
        const storage = await getStorage();
        return readStoreProfile(
          await storage.getDocument(storeSettingsCollection.name, STORE_PROFILE_ID),
        );
      },
    }),
    defineOp({
      name: "tancommerceGetStoreProfileSettings",
      method: "GET",
      access: "public",
      description: "Read the store profile as CMS staff.",
      input: readInput,
      async run(_input, context) {
        await requireStaff(context, "read");
        const storage = await getStorage();
        return settings(await storage.getDocument(storeSettingsCollection.name, STORE_PROFILE_ID));
      },
    }),
    defineOp({
      name: "tancommerceSaveStoreProfileSettings",
      method: "POST",
      access: "public",
      description: "Save the public store display name as CMS staff.",
      input: saveInput,
      async run(input, context) {
        const actor = await requireStaff(context, "update");
        const storage = await getStorage();
        if (
          storage.readOnly ||
          storage.transactionMode === "batch" ||
          storage.transactionMode === "composite"
        ) {
          throw new CmsError("Store profile requires writable atomic storage.", "NOT_CONFIGURED");
        }
        return storage.transaction(async (transaction) => {
          if (!transaction.lockCollection) {
            throw new CmsError("Store profile requires collection locks.", "NOT_CONFIGURED");
          }
          await transaction.lockCollection(storeSettingsCollection.name);
          const current = await transaction.getDocument(
            storeSettingsCollection.name,
            STORE_PROFILE_ID,
          );
          if (settings(current).version !== input.expectedVersion) {
            throw new CmsError("Store profile changed. Reload and try again.", "CONFLICT");
          }
          await commitDocument(
            storeSettingsCollection.name,
            STORE_PROFILE_ID,
            {
              key: STORE_PROFILE_KEY,
              valueJson: JSON.stringify({ name: input.name }),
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
            STORE_PROFILE_ID,
          );
          if (!saved || saved.deletedAt) {
            throw new CmsError("Store profile could not be saved safely.", "CONFLICT");
          }
          return settings(saved);
        });
      },
    }),
  ] as const;
}
