import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import { assertCollectionAccess, getStorage } from "@tanstack/cms-core/server";
import { z } from "zod";
import { STAFF_ROLES } from "./access.ts";
import {
  shippingClassCollection,
  shippingMethodCollection,
  shippingZoneCollection,
} from "./collections/index.ts";
import {
  exportShippingSetup,
  importShippingSetup,
  planShippingSetup,
  shippingClassMappingsSchema,
  shippingSetupBundleSchema,
  shippingSetupPreviewToken,
} from "./shipping-setup-transfer.ts";

async function requireStaff(
  context: CmsOpContext,
  action: "read" | "create",
  classMappings: boolean,
) {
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
    throw new CmsError("Shipping setup transfer requires a CMS staff session.", "FORBIDDEN");
  }
  assertCollectionAccess(session, shippingZoneCollection.name, action);
  assertCollectionAccess(session, shippingMethodCollection.name, action);
  if (classMappings) {
    assertCollectionAccess(session, shippingClassCollection.name, "read");
  }
}

async function withShippingLocks<T>(
  run: (
    tx: Parameters<Parameters<Awaited<ReturnType<typeof getStorage>>["transaction"]>[0]>[0],
  ) => Promise<T>,
) {
  const storage = await getStorage();
  if (storage.readOnly || storage.transactionMode !== "atomic") {
    throw new CmsError("Shipping setup transfer requires atomic storage.", "NOT_CONFIGURED");
  }
  return storage.transaction(async (tx) => {
    if (!tx.lockCollection) {
      throw new CmsError("Shipping setup transfer requires collection locks.", "NOT_CONFIGURED");
    }
    for (const collection of [
      shippingClassCollection.name,
      shippingMethodCollection.name,
      shippingZoneCollection.name,
    ].sort()) {
      await tx.lockCollection(collection);
    }
    return run(tx);
  });
}

const planInput = z.strictObject({
  bundle: shippingSetupBundleSchema,
  classMappings: shippingClassMappingsSchema,
});

export function shippingSetupTransferOps() {
  return [
    defineOp({
      name: "tancommerceExportShippingSetup",
      method: "POST",
      access: "public",
      description: "Export supported shipping zones and methods with a source namespace.",
      input: z.strictObject({ namespace: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/) }),
      async run({ namespace }, context) {
        await requireStaff(context, "read", false);
        return withShippingLocks((tx) => exportShippingSetup(tx, namespace));
      },
    }),
    defineOp({
      name: "tancommercePreviewShippingSetupImport",
      method: "POST",
      access: "public",
      description: "Preview an append-only shipping setup import.",
      input: planInput,
      async run({ bundle, classMappings }, context) {
        await requireStaff(context, "create", classMappings.length > 0);
        return withShippingLocks(async (tx) => {
          const plan = await planShippingSetup(tx, bundle, classMappings);
          return {
            create: plan.pending.length,
            unchanged: plan.unchanged,
            previewToken: shippingSetupPreviewToken(bundle, classMappings),
          };
        });
      },
    }),
    defineOp({
      name: "tancommerceImportShippingSetup",
      method: "POST",
      access: "public",
      description: "Import previewed shipping zones and methods without overwriting records.",
      input: planInput.extend({ previewToken: z.hash("sha256") }),
      async run({ bundle, classMappings, previewToken }, context) {
        await requireStaff(context, "create", classMappings.length > 0);
        if (shippingSetupPreviewToken(bundle, classMappings) !== previewToken) {
          throw new CmsError("Shipping setup differs from the preview.", "BAD_REQUEST");
        }
        return withShippingLocks(async (tx) =>
          importShippingSetup(await planShippingSetup(tx, bundle, classMappings), context),
        );
      },
    }),
  ] as const;
}
