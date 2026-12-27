import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import { getStorage } from "@tanstack/cms-core/server";
import { z } from "zod";
import { STAFF_ROLES } from "./access.ts";
import { storeSettingsCollection } from "./collections/index.ts";
import {
  cartNavigationSettings,
  CART_NAVIGATION_SETTING_ID,
  loadCartNavigationSettings,
} from "./cart-navigation.ts";
import { putTransactionalDocument } from "./transactional-document.ts";

async function requireStaff(context: CmsOpContext, action: "read" | "update") {
  const { session, request } = context;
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
    throw new CmsError("Cart navigation requires a CMS staff session.", "FORBIDDEN");
  }
  const { assertCollectionAccess } = await import("@tanstack/cms-core/server");
  assertCollectionAccess(session, storeSettingsCollection.name, action);
  return session.user.id;
}

export function cartNavigationOps() {
  return [
    defineOp({
      name: "tancommerceGetCartNavigation",
      method: "GET",
      access: "public",
      description: "Read the public cart redirect preference.",
      input: z.strictObject({}),
      async run() {
        const { redirectAfterAdd } = await loadCartNavigationSettings();
        return { redirectAfterAdd };
      },
    }),
    defineOp({
      name: "tancommerceGetCartNavigationSettings",
      method: "GET",
      access: "public",
      description: "Read cart navigation settings as CMS staff.",
      input: z.strictObject({}),
      async run(_input, context) {
        await requireStaff(context, "read");
        return loadCartNavigationSettings();
      },
    }),
    defineOp({
      name: "tancommerceSaveCartNavigationSettings",
      method: "POST",
      access: "public",
      description: "Save cart navigation settings as CMS staff.",
      input: z.strictObject({
        redirectAfterAdd: z.boolean(),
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
          throw new CmsError("Cart navigation requires atomic storage.", "NOT_CONFIGURED");
        }
        return storage.transaction(async (tx) => {
          if (!tx.lockCollection) {
            throw new CmsError("Cart navigation requires collection locks.", "NOT_CONFIGURED");
          }
          await tx.lockCollection(storeSettingsCollection.name);
          const existing = await tx.getDocument(
            storeSettingsCollection.name,
            CART_NAVIGATION_SETTING_ID,
          );
          const current = cartNavigationSettings(existing);
          if (current.version !== input.expectedVersion) {
            throw new CmsError("Cart navigation changed. Reload and try again.", "CONFLICT");
          }
          await putTransactionalDocument({
            tx,
            collection: storeSettingsCollection.name,
            id: CART_NAVIGATION_SETTING_ID,
            title: "cart_redirect_after_add",
            existing,
            expectedRevision: Number(current.version),
            document: {
              key: "cart_redirect_after_add",
              valueJson: input.redirectAfterAdd ? "yes" : "no",
              published: false,
              updatedBy: actor,
            },
          });
          return cartNavigationSettings(
            await tx.getDocument(storeSettingsCollection.name, CART_NAVIGATION_SETTING_ID),
          );
        });
      },
    }),
  ] as const;
}
