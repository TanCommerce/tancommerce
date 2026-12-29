import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import {
  assertCollectionAccess,
  enableHandler,
  eventHandlers,
  getStorage,
  isHandlerDisabled,
  listDeadLetterEvents,
  listEventSchedules,
} from "@tanstack/cms-core/server";
import { z } from "zod";
import { STAFF_ROLES } from "./access.ts";
import { storeSettingsCollection } from "./collections/index.ts";

export type CommerceOperatorStatusOptions = {
  /** Exact IDs of this store's registered TanCommerce handlers. */
  handlerIds: ReadonlyArray<string>;
  /** Permit re-enabling disabled handlers for future events. Does not replay dead letters. */
  allowEnable?: boolean;
};

const deliveryLedger = z.object({
  deliveries: z.record(
    z.string(),
    z.object({ status: z.string(), attempts: z.int().nonnegative() }),
  ),
});

export function validateCommerceOperatorStatus(options: CommerceOperatorStatusOptions) {
  if (
    !Array.isArray(options.handlerIds) ||
    !options.handlerIds.length ||
    options.handlerIds.length > 100 ||
    new Set(options.handlerIds).size !== options.handlerIds.length ||
    options.handlerIds.some(
      (id) => typeof id !== "string" || !/^tancommerce\.[a-zA-Z0-9_.-]{1,180}$/.test(id),
    )
  ) {
    throw new Error("Commerce operator status requires unique, explicit TanCommerce handler IDs.");
  }
}

function registeredIds(options: CommerceOperatorStatusOptions) {
  const registered = new Set(eventHandlers().map(({ id }) => id));
  if (options.handlerIds.some((id) => !registered.has(id))) {
    throw new CmsError("A configured commerce handler is not registered.", "NOT_CONFIGURED");
  }
  return new Set(options.handlerIds);
}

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
    throw new CmsError("Commerce operator status requires a CMS staff session.", "FORBIDDEN");
  }
  assertCollectionAccess(session, storeSettingsCollection.name, action);
}

export function commerceOperatorStatusOps(options: CommerceOperatorStatusOptions) {
  return [
    defineOp({
      name: "tancommerceGetOperatorStatus",
      method: "GET",
      access: "public",
      description: "Read redacted status for configured commerce handlers.",
      input: z.strictObject({ offset: z.int().nonnegative().max(1_000_000).optional() }),
      async run({ offset = 0 }, context) {
        await requireStaff(context, "read");
        const ids = registeredIds(options);
        const storage = await getStorage();
        const [handlers, schedules, deadLetters] = await Promise.all([
          Promise.all([...ids].map(async (id) => ({ id, disabled: await isHandlerDisabled(id) }))),
          listEventSchedules(),
          listDeadLetterEvents({ limit: 50, offset }),
        ]);
        const failures = deadLetters.flatMap((record) => {
          const ledger = deliveryLedger.safeParse(record.data);
          if (!ledger.success) {
            return [];
          }
          const failed = Object.entries(ledger.data.deliveries)
            .filter(([id, entry]) => ids.has(id) && entry.status === "dead")
            .map(([handlerId, entry]) => ({ handlerId, attempts: entry.attempts }));
          return failed.length
            ? [
                {
                  eventId: record.id,
                  type: record.type,
                  failedAt: record.failedAt,
                  handlers: failed,
                },
              ]
            : [];
        });
        return {
          storage: {
            name: storage.name,
            readOnly: storage.readOnly ?? false,
            schedulesSupported: Boolean(storage.listSchedules),
            deadLettersSupported: Boolean(storage.listDeadLetters),
          },
          handlers,
          schedules: schedules
            .filter(({ handlerId }) => ids.has(handlerId))
            .map(({ handlerId, cron, nextRunAt }) => ({ handlerId, cron, nextRunAt })),
          failures,
          nextOffset: deadLetters.length === 50 ? offset + 50 : null,
        };
      },
    }),
    ...(options.allowEnable
      ? [
          defineOp({
            name: "tancommerceEnableOperatorHandler",
            method: "POST",
            access: "public",
            description: "Re-enable a configured commerce handler for future events.",
            input: z.strictObject({ handlerId: z.string().min(1).max(200) }),
            async run({ handlerId }, context) {
              await requireStaff(context, "update");
              if (!registeredIds(options).has(handlerId)) {
                throw new CmsError("Commerce handler is not available.", "FORBIDDEN");
              }
              const storage = await getStorage();
              if (storage.readOnly) {
                throw new CmsError("Handler state is read-only.", "NOT_CONFIGURED");
              }
              const wasDisabled = await isHandlerDisabled(handlerId);
              if (wasDisabled) {
                await enableHandler(handlerId);
              }
              return { handlerId, enabled: true, changed: wasDisabled, replayed: false };
            },
          }),
        ]
      : []),
  ] as const;
}
