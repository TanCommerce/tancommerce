import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import { assertCollectionAccess, getStorage } from "@tanstack/cms-core/server";
import { z } from "zod";
import { STAFF_ROLES } from "./access.ts";
import { taxClassCollection } from "./collections/index.ts";
import {
  exportTaxClasses,
  importTaxClasses,
  planTaxClasses,
  taxClassBundleSchema,
  taxClassPreviewToken,
} from "./tax-class-transfer.ts";

function requireStaff(context: CmsOpContext, write: boolean) {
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
    throw new CmsError("Tax class transfer requires a CMS staff session.", "FORBIDDEN");
  }
  assertCollectionAccess(session, taxClassCollection.name, "read");
  if (write) {
    assertCollectionAccess(session, taxClassCollection.name, "create");
    assertCollectionAccess(session, taxClassCollection.name, "publish");
  }
  return session.user.id;
}

async function withLock<T>(
  run: (
    tx: Parameters<Parameters<Awaited<ReturnType<typeof getStorage>>["transaction"]>[0]>[0],
  ) => Promise<T>,
) {
  const storage = await getStorage();
  if (storage.readOnly || storage.transactionMode !== "atomic") {
    throw new CmsError("Tax class transfer requires atomic storage.", "NOT_CONFIGURED");
  }
  return storage.transaction(async (tx) => {
    if (!tx.lockCollection) {
      throw new CmsError("Tax class transfer requires collection locks.", "NOT_CONFIGURED");
    }
    await tx.lockCollection(taxClassCollection.name);
    return run(tx);
  });
}

export function taxClassTransferOps() {
  return [
    defineOp({
      name: "tancommerceExportTaxClasses",
      method: "GET",
      access: "public",
      description: "Export published additional tax classes.",
      input: z.strictObject({}),
      async run(_input, context) {
        requireStaff(context, false);
        return withLock(exportTaxClasses);
      },
    }),
    defineOp({
      name: "tancommercePreviewTaxClassImport",
      method: "POST",
      access: "public",
      description: "Preview additional tax class import.",
      input: z.strictObject({ bundle: taxClassBundleSchema }),
      async run({ bundle }, context) {
        requireStaff(context, true);
        return withLock(async (tx) => {
          const plan = await planTaxClasses(tx, bundle);
          return {
            create: plan.pending.length,
            unchanged: plan.unchanged,
            previewToken: taxClassPreviewToken(bundle),
          };
        });
      },
    }),
    defineOp({
      name: "tancommerceImportTaxClasses",
      method: "POST",
      access: "public",
      description: "Import previewed tax classes without overwriting existing classes.",
      input: z.strictObject({ bundle: taxClassBundleSchema, previewToken: z.hash("sha256") }),
      async run({ bundle, previewToken }, context) {
        const actor = requireStaff(context, true);
        if (taxClassPreviewToken(bundle) !== previewToken) {
          throw new CmsError("Tax classes differ from the preview.", "CONFLICT");
        }
        return withLock(async (tx) =>
          importTaxClasses(await planTaxClasses(tx, bundle), actor, {
            session: context.session,
            ctx: context.access,
          }),
        );
      },
    }),
  ] as const;
}
