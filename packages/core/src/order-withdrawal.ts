import { createHash } from "node:crypto";
import { CmsError, defineEventHandler, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import type { StorageOps } from "@tanstack/cms-core/storage";
import {
  commitDocument,
  enqueueEvent,
  kickDispatch,
  systemContext,
} from "@tanstack/cms-core/server";
import { z } from "zod";
import { getCheckoutStorage } from "./checkout-store.ts";
import {
  orderCollection,
  orderNoteCollection,
  orderWithdrawalCollection,
} from "./collections/index.ts";
import { getMailAdapter, noopMailAdapter } from "./mail.ts";
import type { OrderWithdrawalConfig } from "./types.ts";

const writeContext = systemContext("record private order withdrawal requests");
const hashSchema = z.hash("sha256");
const emailSchema = z.email().max(254);
const inputSchema = z
  .strictObject({
    requestId: z.uuid(),
    firstName: z.string().trim().min(1).max(100),
    lastName: z.string().trim().min(1).max(100),
    email: emailSchema,
    confirmEmail: emailSchema,
    orderNumber: z.string().trim().min(1).max(150),
    scope: z.enum(["full", "items"]),
    details: z.string().trim().max(3000).default(""),
  })
  .refine((input) => input.email.toLowerCase() === input.confirmEmail.toLowerCase(), {
    message: "Email addresses must match.",
    path: ["confirmEmail"],
  })
  .refine((input) => input.scope !== "items" || input.details.length > 0, {
    message: "Describe the items to withdraw.",
    path: ["details"],
  });
const stateSchema = z.object({
  requestId: z.uuid(),
  firstName: z.string().min(1).max(100),
  lastName: z.string().min(1).max(100),
  email: emailSchema,
  orderNumber: z.string().min(1).max(150),
  scope: z.enum(["full", "items"]),
  details: z.string().max(3000),
  orderId: z.string().optional(),
  olderThan14Days: z.boolean().optional(),
  createdAt: z.int().nonnegative(),
  reviewedAt: z.int().nonnegative().optional(),
  reviewedBy: z.string().optional(),
});
const eventType = "tancommerce.order-withdrawal.requested";
const eventSchema = z.object({
  storeId: z.string(),
  id: hashSchema,
  audience: z.enum(["customer", "merchant"]),
});
const listSchema = z.strictObject({
  cursor: hashSchema.optional(),
  limit: z.int().min(1).max(50).default(25),
});
const reviewSchema = z.strictObject({ id: hashSchema, revision: z.int().positive() });

function digest(parts: Array<string>) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

function configuredOrigin(config: OrderWithdrawalConfig) {
  const url = URL.parse(config.origin);
  if (
    !url ||
    url.origin !== config.origin ||
    (url.protocol !== "https:" &&
      !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))
  ) {
    throw new CmsError("Order withdrawal origin is unavailable.", "NOT_CONFIGURED");
  }
  return url.origin;
}

function requirePublicRequest(context: CmsOpContext, config: OrderWithdrawalConfig) {
  const { request, session, actor } = context;
  const origin = configuredOrigin(config);
  if (
    !request ||
    !["api", "human"].includes(actor) ||
    session.agent ||
    session.scope?.apiKeyId ||
    new URL(request.url).origin !== origin ||
    request.headers.get("origin") !== origin
  ) {
    throw new CmsError("A same-origin request is required.", "FORBIDDEN");
  }
  return request;
}

function requireStaff(context: CmsOpContext) {
  const { request, session, actor } = context;
  if (
    !request ||
    !["api", "human"].includes(actor) ||
    session.agent ||
    !session.isAuthenticated ||
    !session.user?.id ||
    !session.permissions.includes("content.read") ||
    session.scope?.apiKeyId ||
    session.scope?.collections
  ) {
    throw new CmsError("Authorized withdrawal staff access is required.", "FORBIDDEN");
  }
  return { request, session, userId: session.user.id };
}

async function authorize(
  config: OrderWithdrawalConfig,
  staff: ReturnType<typeof requireStaff>,
  transaction: StorageOps,
  action: "read" | "review",
) {
  let allowed: boolean;
  try {
    allowed = (await config.authorizeReview({ ...staff, transaction, action })) === true;
  } catch {
    throw new CmsError("Withdrawal authorization is unavailable.", "INTERNAL");
  }
  if (!allowed) {
    throw new CmsError("Authorized withdrawal staff access is required.", "FORBIDDEN");
  }
}

async function submitWithdrawal(
  storeId: string,
  config: OrderWithdrawalConfig,
  context: CmsOpContext,
  input: unknown,
) {
  const request = requirePublicRequest(context, config);
  const data = inputSchema.parse(input);
  let admitted: boolean;
  try {
    admitted = (await config.admit({ request, email: data.email.toLowerCase() })) === true;
  } catch {
    throw new CmsError("Withdrawal submission is unavailable.", "INTERNAL");
  }
  if (!admitted) {
    throw new CmsError("Please wait before submitting another request.", "RATE_LIMITED");
  }

  const storage = await getCheckoutStorage();
  await storage.transaction(async (transaction) => {
    if (!transaction.lockCollection) {
      throw new CmsError("Withdrawal intake requires collection locks.", "NOT_CONFIGURED");
    }
    await transaction.lockCollection(orderWithdrawalCollection.name);
    const matches = await transaction.queryDocuments({
      collections: [orderCollection.name],
      where: [{ field: "orderNumber", value: data.orderNumber, scalar: true }],
      limit: 2,
    });
    const candidate = matches.items.length === 1 ? matches.items[0] : null;
    const savedEmail = emailSchema.safeParse(candidate?.doc.customerEmail);
    const matched =
      candidate &&
      !candidate.deletedAt &&
      candidate.doc.published !== true &&
      savedEmail.success &&
      savedEmail.data.toLowerCase() === data.email.toLowerCase()
        ? candidate
        : null;
    const id = matched
      ? digest([storeId, "matched", matched.id])
      : digest([storeId, "unmatched", data.requestId]);
    if (await transaction.getDocument(orderWithdrawalCollection.name, id)) {
      return;
    }
    const now = Date.now();
    const placedAt =
      typeof matched?.doc.placedAt === "string" ? Date.parse(matched.doc.placedAt) : Number.NaN;
    const withdrawal = {
      requestId: data.requestId,
      firstName: data.firstName,
      lastName: data.lastName,
      email: data.email,
      orderNumber: data.orderNumber,
      scope: data.scope,
      details: data.details,
      createdAt: now,
      ...(matched ? { orderId: matched.id } : null),
      ...(Number.isFinite(placedAt) ? { olderThan14Days: now - placedAt > 14 * 86_400_000 } : null),
    };
    await commitDocument(
      orderWithdrawalCollection.name,
      id,
      { storeId, withdrawal, published: false },
      {
        ctx: writeContext,
        actor: "tancommerce-withdrawal",
        expectedRevision: 0,
        expectedPendingVersion: 0,
      },
    );
    if (matched) {
      const noteId = digest([storeId, "withdrawal-note", matched.id]);
      const createdAt = new Date(now).toISOString();
      await commitDocument(
        orderNoteCollection.name,
        noteId,
        {
          orderId: matched.id,
          authorId: "tancommerce-withdrawal",
          note: "Order withdrawal requested. Review the private withdrawal queue.",
          createdAt,
          noteSortKey: `${createdAt}#${noteId}`,
          published: false,
        },
        {
          ctx: writeContext,
          actor: "tancommerce-withdrawal",
          expectedRevision: 0,
          expectedPendingVersion: 0,
        },
      );
    }
    const audiences = [
      ...(config.notifyCustomer !== false ? ["customer" as const] : []),
      ...(config.notifyMerchant !== false ? ["merchant" as const] : []),
    ];
    for (const audience of audiences) {
      const eventId = await enqueueEvent(transaction, {
        type: eventType,
        documentId: id,
        actor: "tancommerce-withdrawal",
        occurredAt: new Date(now).toISOString(),
        payload: { storeId, id, audience },
      });
      if (!eventId) {
        throw new CmsError("Withdrawal notification queue is unavailable.", "INTERNAL");
      }
    }
  });
  kickDispatch();
  // Matching and duplicate state are deliberately absent from the public response.
  return { received: true };
}

export function orderWithdrawalOps(storeId: string, config: OrderWithdrawalConfig) {
  return [
    defineOp({
      name: "tancommerceSubmitOrderWithdrawal",
      method: "POST",
      access: "public",
      description: "Submit a private order withdrawal request for merchant review.",
      input: inputSchema,
      async run(input, context) {
        return submitWithdrawal(storeId, config, context, input);
      },
    }),
    defineOp({
      name: "tancommerceListOrderWithdrawals",
      method: "GET",
      access: "public",
      description: "List the authorized single-store withdrawal queue.",
      input: listSchema,
      async run(input, context) {
        const staff = requireStaff(context);
        const { cursor, limit } = listSchema.parse(input);
        const storage = await getCheckoutStorage();
        return storage.transaction(async (transaction) => {
          await authorize(config, staff, transaction, "read");
          const page = await transaction.queryDocuments({
            collections: [orderWithdrawalCollection.name],
            where: [
              { field: "storeId", value: storeId, scalar: true },
              ...(cursor ? [{ field: "id", op: "gt" as const, value: cursor, scalar: true }] : []),
            ],
            sort: { field: "id", dir: "asc" },
            limit: limit + 1,
          });
          const rows = page.items.slice(0, limit);
          return {
            items: rows.map((row) => ({
              id: row.id,
              revision: z.int().positive().parse(row.doc._revision),
              ...stateSchema.parse(row.doc.withdrawal),
            })),
            nextCursor: page.items.length > limit ? (rows.at(-1)?.id ?? null) : null,
          };
        });
      },
    }),
    defineOp({
      name: "tancommerceReviewOrderWithdrawal",
      method: "POST",
      access: "public",
      description: "Mark a withdrawal request reviewed without changing its order or payment.",
      input: reviewSchema,
      async run(input, context) {
        const staff = requireStaff(context);
        if (!staff.session.permissions.includes("content.publish")) {
          throw new CmsError("Withdrawal review requires the CMS publish permission.", "FORBIDDEN");
        }
        const { id, revision } = reviewSchema.parse(input);
        const storage = await getCheckoutStorage();
        return storage.transaction(async (transaction) => {
          if (!transaction.lockCollection) {
            throw new CmsError("Withdrawal review requires collection locks.", "NOT_CONFIGURED");
          }
          await transaction.lockCollection(orderWithdrawalCollection.name);
          await authorize(config, staff, transaction, "review");
          const record = await transaction.getDocument(orderWithdrawalCollection.name, id);
          if (!record || record.deletedAt || record.doc.storeId !== storeId) {
            throw new CmsError("Withdrawal request not found.", "NOT_FOUND");
          }
          const state = stateSchema.parse(record.doc.withdrawal);
          if (z.int().positive().parse(record.doc._revision) !== revision) {
            throw new CmsError("Withdrawal request has changed.", "CONFLICT");
          }
          if (state.reviewedAt === undefined) {
            await commitDocument(
              orderWithdrawalCollection.name,
              id,
              {
                storeId,
                withdrawal: { ...state, reviewedAt: Date.now(), reviewedBy: staff.userId },
                published: false,
              },
              {
                ctx: writeContext,
                actor: staff.userId,
                expectedRevision: revision,
                expectedPendingVersion: 0,
              },
            );
          }
          return { reviewed: true };
        });
      },
    }),
  ];
}

export function withdrawalEventHandler(storeId: string, config: OrderWithdrawalConfig) {
  return defineEventHandler({
    id: `tancommerce.order-withdrawal-${digest([storeId]).slice(0, 12)}`,
    on: eventType,
    maxAttempts: 10,
    async run({ event }) {
      const parsed = eventSchema.safeParse(event.payload);
      if (!parsed.success || parsed.data.storeId !== storeId) {
        return;
      }
      const { id, audience } = parsed.data;
      const storage = await getCheckoutStorage();
      const record = await storage.getDocument(orderWithdrawalCollection.name, id);
      if (!record || record.deletedAt || record.doc.storeId !== storeId) {
        return;
      }
      const state = stateSchema.parse(record.doc.withdrawal);
      const recipients = audience === "customer" ? [state.email] : [...config.merchantEmails];
      if (!recipients.length || recipients.some((email) => !emailSchema.safeParse(email).success)) {
        throw new Error("Withdrawal notification recipients are unavailable.");
      }
      const mail = getMailAdapter();
      if (mail === noopMailAdapter) {
        throw new Error("Withdrawal mail adapter is not configured.");
      }
      const text = [
        `Order number: ${state.orderNumber}`,
        `Name: ${state.firstName} ${state.lastName}`,
        `Email: ${state.email}`,
        `Scope: ${state.scope}`,
        ...(state.details ? [`Details: ${state.details}`] : []),
        ...(audience === "merchant" && !state.orderId
          ? ["No matching order was found. Review manually."]
          : []),
        ...(audience === "merchant" && state.olderThan14Days
          ? [
              "The order was placed more than 14 days ago. Check the delivery date and applicable policy.",
            ]
          : []),
      ].join("\n");
      await mail.send({
        to: audience === "customer" ? recipients[0] : recipients,
        subject:
          audience === "customer"
            ? "Order withdrawal request received"
            : "Order withdrawal request",
        text,
        idempotencyKey: `tancommerce-withdrawal-${id}-${audience}`,
      });
    },
  });
}
