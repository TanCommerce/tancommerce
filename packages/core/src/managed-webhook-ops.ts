import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import { assertCollectionAccess, getStorage } from "@tanstack/cms-core/server";
import { z } from "zod";
import { STAFF_ROLES } from "./access.ts";
import { storeSettingsCollection, webhookSubscriptionsCollection } from "./collections/index.ts";
import {
  managedWebhookInput,
  managedWebhookSettingsId,
  managedWebhookSettingsView,
  readManagedWebhookSettings,
  resolveManagedWebhookSecret,
} from "./managed-webhooks.ts";
import type { ManagedWebhooksOptions } from "./managed-webhooks.ts";
import { putTransactionalDocument } from "./transactional-document.ts";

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
    throw new CmsError("Webhook settings require a CMS staff session.", "FORBIDDEN");
  }
  assertCollectionAccess(session, storeSettingsCollection.name, action);
}

export function managedWebhookOps(storeId: string, options: ManagedWebhooksOptions) {
  const collection = webhookSubscriptionsCollection.name;
  const id = managedWebhookSettingsId(storeId);
  return [
    defineOp({
      name: "tancommerceGetWebhookSubscriptions",
      method: "GET",
      access: "public",
      description: "Read webhook subscription settings as CMS staff.",
      input: z.strictObject({}),
      async run(_input, context) {
        await requireStaff(context, "read");
        const storage = await getStorage();
        return managedWebhookSettingsView(
          readManagedWebhookSettings(await storage.getDocument(collection, id), storeId),
        );
      },
    }),
    defineOp({
      name: "tancommerceSaveWebhookSubscription",
      method: "POST",
      access: "public",
      description: "Create, update, disable or rotate a webhook subscription as CMS staff.",
      input: managedWebhookInput,
      async run(input, context) {
        await requireStaff(context, "update");
        if (
          !options.customerEvents &&
          input.topics.some((topic) => topic.startsWith("customer."))
        ) {
          throw new CmsError("Customer webhook events are not enabled.", "BAD_REQUEST");
        }
        if (input.secretRef) {
          await resolveManagedWebhookSecret(options, storeId, input.id, input.secretRef);
        }
        const storage = await getStorage();
        if (storage.readOnly || storage.transactionMode !== "atomic") {
          throw new CmsError("Webhook settings require writable atomic storage.", "NOT_CONFIGURED");
        }
        return storage.transaction(async (tx) => {
          if (!tx.lockCollection) {
            throw new CmsError("Webhook settings require collection locks.", "NOT_CONFIGURED");
          }
          await tx.lockCollection(collection);
          const existing = await tx.getDocument(collection, id);
          const current = readManagedWebhookSettings(existing, storeId);
          if (current.version !== input.expectedVersion) {
            throw new CmsError("Webhook settings changed. Reload and try again.", "CONFLICT");
          }
          const previous = current.subscriptions.find((item) => item.id === input.id);
          const secretRef = input.secretRef ?? previous?.secretRef;
          if (!secretRef) {
            throw new CmsError(
              "A provisioned webhook secret reference is required.",
              "BAD_REQUEST",
            );
          }
          const next = {
            id: input.id,
            url: input.url,
            topics: input.topics,
            enabled: input.enabled,
            secretRef,
          };
          const subscriptions = [
            ...current.subscriptions.filter((item) => item.id !== input.id),
            next,
          ];
          if (subscriptions.length > 50) {
            throw new CmsError("At most 50 webhook subscriptions are supported.", "BAD_REQUEST");
          }
          await putTransactionalDocument({
            tx,
            collection,
            id,
            title: storeId,
            existing,
            expectedRevision: current.version,
            document: { storeId, subscriptions, published: false },
          });
          return managedWebhookSettingsView({ version: current.version + 1, subscriptions });
        });
      },
    }),
  ] as const;
}
