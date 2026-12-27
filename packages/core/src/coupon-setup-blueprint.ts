import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import { getStorage } from "@tanstack/cms-core/server";
import { z } from "zod";
import { STAFF_ROLES } from "./access.ts";
import { storeSettingsCollection } from "./collections/index.ts";
import { loadCouponCalculationMode, loadCouponEnabled } from "./coupon.ts";
import { putTransactionalDocument } from "./transactional-document.ts";

const blueprintSchema = z.strictObject({
  schemaVersion: z.literal(1),
  couponEnabled: z.boolean(),
  couponCalculation: z.enum(["independent", "sequential"]),
});
const versionsSchema = z.strictObject({
  enabled: z.int().nonnegative().safe(),
  calculation: z.int().nonnegative().safe(),
});
const importSchema = z.strictObject({
  blueprint: blueprintSchema,
  expectedVersions: versionsSchema,
});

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
    throw new CmsError("Coupon setup requires a CMS staff session.", "FORBIDDEN");
  }
  const { assertCollectionAccess } = await import("@tanstack/cms-core/server");
  assertCollectionAccess(session, storeSettingsCollection.name, action);
  return session.user.id;
}

/** Export and restore only the two supported coupon policy settings. */
export function couponSetupBlueprintOps() {
  return [
    defineOp({
      name: "tancommerceGetCouponSetupBlueprint",
      method: "GET",
      access: "public",
      description: "Export the supported coupon policy settings without private store data.",
      input: z.strictObject({}),
      async run(_input, context) {
        await requireStaff(context, "read");
        const storage = await getStorage();
        const enabled = await loadCouponEnabled(storage);
        const calculation = await loadCouponCalculationMode(storage);
        return {
          blueprint: {
            schemaVersion: 1 as const,
            couponEnabled: enabled.enabled,
            couponCalculation: calculation.mode,
          },
          versions: { enabled: enabled.revision, calculation: calculation.revision },
        };
      },
    }),
    defineOp({
      name: "tancommerceImportCouponSetupBlueprint",
      method: "POST",
      access: "public",
      description: "Restore supported coupon policy settings with revision checks.",
      input: importSchema,
      async run(input, context) {
        const actor = await requireStaff(context, "update");
        const storage = await getStorage();
        if (
          storage.readOnly ||
          storage.transactionMode === "batch" ||
          storage.transactionMode === "composite"
        ) {
          throw new CmsError("Coupon setup requires writable atomic storage.", "NOT_CONFIGURED");
        }
        return storage.transaction(async (tx) => {
          if (!tx.lockCollection) {
            throw new CmsError("Coupon setup requires collection locks.", "NOT_CONFIGURED");
          }
          const collection = storeSettingsCollection.name;
          await tx.lockCollection(collection);
          const enabled = await loadCouponEnabled(tx);
          const calculation = await loadCouponCalculationMode(tx);
          if (
            enabled.revision >= Number.MAX_SAFE_INTEGER ||
            calculation.revision >= Number.MAX_SAFE_INTEGER ||
            enabled.revision !== input.expectedVersions.enabled ||
            calculation.revision !== input.expectedVersions.calculation
          ) {
            throw new CmsError("Coupon setup changed. Reload and try again.", "CONFLICT");
          }
          for (const setting of [
            {
              id: "coupon-enabled",
              key: "coupon_enabled",
              value: input.blueprint.couponEnabled ? "yes" : "no",
              revision: enabled.revision,
            },
            {
              id: "coupon-calculation",
              key: "coupon_calculation",
              value: input.blueprint.couponCalculation,
              revision: calculation.revision,
            },
          ]) {
            await putTransactionalDocument({
              tx,
              collection,
              id: setting.id,
              title: setting.key,
              existing: await tx.getDocument(collection, setting.id),
              expectedRevision: setting.revision,
              document: {
                key: setting.key,
                valueJson: setting.value,
                published: false,
                updatedBy: actor,
              },
            });
          }
          return {
            blueprint: input.blueprint,
            versions: { enabled: enabled.revision + 1, calculation: calculation.revision + 1 },
          };
        });
      },
    }),
  ] as const;
}
