import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import { assertCollectionAccess, getStorage } from "@tanstack/cms-core/server";
import { z } from "zod";
import { STAFF_ROLES } from "./access.ts";
import { storeSettingsCollection } from "./collections/index.ts";
import {
  changedStoreSetupFields,
  readStoreSetup,
  storeSetupBundleSchema,
  storeSetupPreviewToken,
  writeStoreSetup,
} from "./store-setup-transfer.ts";

async function requireStaff(context: CmsOpContext, action: "read" | "update") {
  const { request, session } = context;
  if (
    !request ||
    !["api", "human"].includes(context.actor) ||
    session.agent ||
    !session.isAuthenticated ||
    !session.user?.id ||
    !STAFF_ROLES.some((role) => role === session.role) ||
    session.scope?.apiKeyId ||
    session.scope?.collections
  ) {
    throw new CmsError("Store setup transfer requires a CMS staff session.", "FORBIDDEN");
  }
  assertCollectionAccess(session, storeSettingsCollection.name, action);
  return session.user.id;
}

function requireCompleteTaxPolicy(bundle: z.infer<typeof storeSetupBundleSchema>) {
  if (
    bundle.settings.taxPolicy.calculationBasedOn === "base" &&
    !bundle.settings.taxPolicy.shopTaxAddress
  ) {
    throw new CmsError("Base tax calculation requires a shop tax address.", "BAD_REQUEST");
  }
}

async function withLockedSetup<T>(
  run: (
    tx: Parameters<Parameters<Awaited<ReturnType<typeof getStorage>>["transaction"]>[0]>[0],
  ) => Promise<T>,
) {
  const storage = await getStorage();
  if (storage.readOnly || storage.transactionMode !== "atomic") {
    throw new CmsError("Store setup transfer requires atomic storage.", "NOT_CONFIGURED");
  }
  return storage.transaction(async (tx) => {
    if (!tx.lockCollection) {
      throw new CmsError("Store setup transfer requires collection locks.", "NOT_CONFIGURED");
    }
    await tx.lockCollection(storeSettingsCollection.name);
    return run(tx);
  });
}

export function storeSetupTransferOps() {
  return [
    defineOp({
      name: "tancommerceExportStoreSetup",
      method: "GET",
      access: "public",
      description: "Export the allowlisted store setup settings as CMS staff.",
      input: z.strictObject({}),
      async run(_input, context) {
        await requireStaff(context, "read");
        return withLockedSetup(async (tx) => {
          const { bundle, targetRevision } = await readStoreSetup(tx);
          return { bundle, targetRevision };
        });
      },
    }),
    defineOp({
      name: "tancommercePreviewStoreSetupImport",
      method: "POST",
      access: "public",
      description: "Preview changes to allowlisted store setup settings.",
      input: z.strictObject({ bundle: storeSetupBundleSchema }),
      async run({ bundle }, context) {
        await requireStaff(context, "update");
        requireCompleteTaxPolicy(bundle);
        return withLockedSetup(async (tx) => {
          const current = await readStoreSetup(tx);
          return {
            targetRevision: current.targetRevision,
            previewToken: storeSetupPreviewToken(bundle, current.targetRevision),
            changed: changedStoreSetupFields(current.bundle.settings, bundle.settings),
          };
        });
      },
    }),
    defineOp({
      name: "tancommerceImportStoreSetup",
      method: "POST",
      access: "public",
      description: "Apply a previewed store setup bundle with a revision check.",
      input: z.strictObject({
        bundle: storeSetupBundleSchema,
        targetRevision: z.hash("sha256"),
        previewToken: z.hash("sha256"),
      }),
      async run({ bundle, targetRevision, previewToken }, context) {
        const actor = await requireStaff(context, "update");
        requireCompleteTaxPolicy(bundle);
        if (storeSetupPreviewToken(bundle, targetRevision) !== previewToken) {
          throw new CmsError(
            "Store setup differs from the preview. Preview the import again.",
            "BAD_REQUEST",
          );
        }
        return withLockedSetup(async (tx) => {
          const current = await readStoreSetup(tx);
          if (current.targetRevision !== targetRevision) {
            throw new CmsError("Store setup changed. Preview the import again.", "CONFLICT");
          }
          const changed = await writeStoreSetup(tx, current, bundle.settings, actor);
          const updated = await readStoreSetup(tx);
          return { changed, targetRevision: updated.targetRevision };
        });
      },
    }),
  ] as const;
}
