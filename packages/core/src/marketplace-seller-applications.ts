import { enqueueEvent, kickDispatch } from "@tanstack/cms-core/server";
import { orderEmailBody } from "./customer-order-email.ts";
import { getMailAdapter, noopMailAdapter } from "./mail.ts";
import { createHash } from "node:crypto";
import { CmsError, defineEventHandler, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { STAFF_ROLES } from "./access.ts";
import { marketplaceSellerApplicationCollection } from "./collections/index.ts";
import { putTransactionalDocument } from "./transactional-document.ts";
import type { MarketplaceSellerApplicationConfig } from "./types.ts";

const collection = marketplaceSellerApplicationCollection.name;
const identity = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim());
const state = z.enum(["pending", "approved", "declined"]);
const countryCode = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{2}$/);
const applicationDetails = z.strictObject({
  payoutCountry: countryCode.optional(),
  website: z
    .url({ protocol: /^https?$/ })
    .max(2048)
    .refine((value) => {
      const url = new URL(value);
      return !url.username && !url.password;
    })
    .optional(),
});
const fields = z.strictObject({
  ...applicationDetails.shape,
  displayName: z.string().trim().min(1).max(120),
  description: z.string().trim().min(1).max(4000),
});
const applicantIdentity = z.strictObject({
  sellerSubject: identity,
  verifiedEmail: z.email().max(254),
});
const storedApplication = z.object({
  _revision: z.int().positive(),
  marketplaceId: identity,
  status: state,
  displayName: fields.shape.displayName,
  createdAt: z.iso.datetime(),
  application: z.object({
    ...applicationDetails.shape,
    description: fields.shape.description,
    sellerSubject: identity,
    verifiedEmail: applicantIdentity.shape.verifiedEmail,
    decision: z.object({ actor: identity, at: z.iso.datetime() }).optional(),
  }),
});

const applicationEmailEvent = "tancommerce.seller-application.email";
const noticePayload = z.strictObject({
  applicationId: z.string().regex(/^[a-f0-9]{64}$/),
  marketplaceId: identity,
  notice: z.enum(["received", "approved", "declined"]),
});

export function marketplaceSellerApplicationEmailHandler(
  config: MarketplaceSellerApplicationConfig,
) {
  const statusUrl = new URL(config.emailNotifications?.statusUrl ?? "/seller/apply", config.origin);
  if (statusUrl.origin !== config.origin || statusUrl.username || statusUrl.password) {
    throw new Error("The seller application email link must be on the storefront origin.");
  }
  const scope = createHash("sha256").update(config.marketplaceId).digest("hex").slice(0, 12);
  return defineEventHandler({
    id: `tancommerce.seller-application-email-${scope}`,
    on: applicationEmailEvent,
    maxAttempts: 10,
    async run({ event }) {
      const parsed = noticePayload.safeParse(event.payload);
      if (!parsed.success || parsed.data.marketplaceId !== config.marketplaceId) {
        return;
      }
      const { applicationId: id, notice } = parsed.data;
      const { getCheckoutStorage } = await import("./checkout-store.ts");
      const stored = await (await getCheckoutStorage()).getDocument(collection, id);
      const row = storedApplication.safeParse(stored?.doc);
      if (
        !stored ||
        stored.deletedAt ||
        stored.doc.published !== false ||
        !row.success ||
        row.data.marketplaceId !== config.marketplaceId ||
        (notice !== "received" && (row.data.status !== notice || !row.data.application.decision))
      ) {
        return;
      }
      const subject = {
        received: "We received your seller application",
        approved: "Your seller application was approved",
        declined: "Your seller application was declined",
      }[notice];
      const adapter = getMailAdapter();
      if (adapter === noopMailAdapter) {
        throw new Error("Seller application mail adapter is unavailable.");
      }
      try {
        const { text, html } = orderEmailBody(`${subject}. Sign in to view your application.`);
        const href = statusUrl.href.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
        await adapter.send({
          to: row.data.application.verifiedEmail,
          subject,
          text: `${text}\n\n${statusUrl.href}`,
          html: `${html}<p><a href="${href}">View your application</a></p>`,
          idempotencyKey: `tancommerce-seller-application-${id}-${notice}`,
        });
      } catch {
        throw new Error("Seller application email delivery failed.");
      }
    },
  });
}

function applicationId(marketplaceId: string, sellerSubject: string) {
  return createHash("sha256")
    .update(JSON.stringify([marketplaceId, sellerSubject]))
    .digest("hex");
}

export async function requireApprovedMarketplaceApplication(
  tx: StorageOps,
  marketplaceId: string,
  sellerSubject: string,
) {
  const record = await tx.getDocument(collection, applicationId(marketplaceId, sellerSubject));
  const application = storedApplication.safeParse(record?.doc);
  if (
    !record ||
    record.deletedAt ||
    !application.success ||
    application.data.marketplaceId !== marketplaceId ||
    application.data.application.sellerSubject !== sellerSubject ||
    application.data.status !== "approved"
  ) {
    throw new CmsError("An approved seller application is required.", "FORBIDDEN");
  }
  return application.data.application.payoutCountry;
}

function applicantView(row: z.infer<typeof storedApplication>) {
  return {
    displayName: row.displayName,
    description: row.application.description,
    payoutCountry: row.application.payoutCountry,
    website: row.application.website,
    status: row.status,
    createdAt: row.createdAt,
  };
}

export function marketplaceSellerApplicationOps(config: MarketplaceSellerApplicationConfig) {
  const marketplaceId = identity.parse(config.marketplaceId);
  const staticCountries =
    config.payoutCountries && z.array(countryCode).min(1).parse(config.payoutCountries);
  async function payoutCountries() {
    if (!config.resolvePayoutCountries) {
      return staticCountries ? [...new Set(staticCountries)] : null;
    }
    try {
      const discovered = z.array(countryCode).parse(await config.resolvePayoutCountries());
      return [...new Set(discovered)].filter(
        (code) => !staticCountries || staticCountries.includes(code),
      );
    } catch {
      throw new CmsError("Payout countries are temporarily unavailable.", "NOT_CONFIGURED");
    }
  }
  const origin = new URL(config.origin);
  if (origin.protocol !== "https:" || origin.origin !== config.origin) {
    throw new Error("Configure an HTTPS origin for marketplace seller applications.");
  }

  function requestFor(ctx: CmsOpContext) {
    const { request, actor, session } = ctx;
    if (
      !request ||
      !["api", "human"].includes(actor) ||
      session.agent ||
      session.scope?.apiKeyId ||
      session.scope?.collections ||
      (request.method === "POST" && request.headers.get("origin") !== origin.origin)
    ) {
      throw new CmsError("Marketplace application access is required.", "FORBIDDEN");
    }
    return request;
  }

  async function applicant(tx: StorageOps, request: Request) {
    const candidate = applicantIdentity.safeParse(
      await config.resolveApplicant({ request, transaction: tx }),
    );
    if (!candidate.success) {
      throw new CmsError("A verified seller account is required.", "FORBIDDEN");
    }
    return candidate.data;
  }

  async function staff(
    tx: StorageOps,
    ctx: CmsOpContext,
    request: Request,
    action: "list" | "decide",
  ) {
    const { session } = ctx;
    if (
      !session.isAuthenticated ||
      !session.user ||
      !STAFF_ROLES.some((role) => role === session.role) ||
      !(await config.authorizeStaff({ request, session, transaction: tx, marketplaceId, action }))
    ) {
      throw new CmsError("Seller application review access is required.", "FORBIDDEN");
    }
    return session.user.id;
  }

  async function queueEmail(
    tx: StorageOps,
    id: string,
    notice: z.infer<typeof noticePayload>["notice"],
  ) {
    if (!config.emailNotifications) {
      return;
    }
    const eventId = await enqueueEvent(tx, {
      type: applicationEmailEvent,
      documentId: id,
      actor: "tancommerce-seller-application",
      occurredAt: new Date().toISOString(),
      payload: { applicationId: id, marketplaceId, notice },
    });
    if (!eventId) {
      throw new CmsError("Seller application email delivery is unavailable.", "NOT_CONFIGURED");
    }
  }

  return [
    defineOp({
      name: "tancommerceSubmitSellerApplication",
      method: "POST",
      access: "public",
      description: "Submit a seller application for the verified host account.",
      input: fields,
      async run(input, ctx) {
        const request = requestFor(ctx);
        const { getCheckoutStorage } = await import("./checkout-store.ts");
        const result = await (
          await getCheckoutStorage()
        ).transaction(async (tx) => {
          const binding = await applicant(tx, request);
          const id = applicationId(marketplaceId, binding.sellerSubject);
          const existing = await tx.getDocument(collection, id);
          if (existing?.deletedAt) {
            throw new CmsError("Seller application is unavailable.", "CONFLICT");
          }
          if (existing) {
            const row = storedApplication.parse(existing.doc);
            if (
              row.marketplaceId !== marketplaceId ||
              row.application.sellerSubject !== binding.sellerSubject ||
              row.displayName !== input.displayName ||
              row.application.description !== input.description ||
              row.application.payoutCountry !== input.payoutCountry ||
              row.application.website !== input.website
            ) {
              throw new CmsError("A seller application already exists.", "CONFLICT");
            }
            return applicantView(row);
          }
          const allowedCountries = await payoutCountries();
          if (
            allowedCountries &&
            (!input.payoutCountry || !allowedCountries.includes(input.payoutCountry))
          ) {
            throw new CmsError(
              "Select a payout country supported by this marketplace.",
              "BAD_REQUEST",
            );
          }
          const { displayName, ...details } = input;
          const document = await putTransactionalDocument({
            tx,
            collection,
            id,
            title: input.displayName,
            existing,
            expectedRevision: 0,
            document: {
              marketplaceId,
              status: "pending",
              published: false,
              displayName,
              application: { ...binding, ...details },
            },
          });
          await queueEmail(tx, id, "received");
          return applicantView(storedApplication.parse(document));
        });
        if (config.emailNotifications) {
          kickDispatch();
        }
        return result;
      },
    }),
    defineOp({
      name: "tancommerceListSellerApplicationPayoutCountries",
      method: "GET",
      access: "public",
      description: "List countries available to a verified seller applicant.",
      input: z.strictObject({}),
      async run(_input, ctx) {
        const request = requestFor(ctx);
        const { getCheckoutStorage } = await import("./checkout-store.ts");
        await (await getCheckoutStorage()).transaction((tx) => applicant(tx, request));
        return payoutCountries();
      },
    }),
    defineOp({
      name: "tancommerceGetSellerApplication",
      method: "GET",
      access: "public",
      description: "Read the verified host account's seller application.",
      input: z.strictObject({}),
      async run(_input, ctx) {
        const request = requestFor(ctx);
        const { getCheckoutStorage } = await import("./checkout-store.ts");
        return (await getCheckoutStorage()).transaction(async (tx) => {
          const binding = await applicant(tx, request);
          const existing = await tx.getDocument(
            collection,
            applicationId(marketplaceId, binding.sellerSubject),
          );
          if (!existing || existing.deletedAt) {
            return null;
          }
          const row = storedApplication.parse(existing.doc);
          if (
            row.marketplaceId !== marketplaceId ||
            row.application.sellerSubject !== binding.sellerSubject
          ) {
            throw new CmsError("Seller application is unavailable.", "CONFLICT");
          }
          return applicantView(row);
        });
      },
    }),
    defineOp({
      name: "tancommerceListSellerApplications",
      method: "GET",
      access: "public",
      description: "List seller applications for authorized marketplace staff.",
      input: z.strictObject({
        status: state.default("pending"),
        limit: z.int().min(1).max(100).default(25),
        offset: z.int().min(0).default(0),
      }),
      async run(input, ctx) {
        const request = requestFor(ctx);
        const { getCheckoutStorage } = await import("./checkout-store.ts");
        return (await getCheckoutStorage()).transaction(async (tx) => {
          await staff(tx, ctx, request, "list");
          const page = await tx.queryDocuments({
            collections: [collection],
            where: [
              { field: "marketplaceId", op: "eq", value: marketplaceId, scalar: true },
              { field: "status", op: "eq", value: input.status, scalar: true },
            ],
            sort: { field: "id", dir: "asc" },
            limit: input.limit,
            offset: input.offset,
          });
          return {
            total: page.total,
            applications: page.items.map((record) => {
              const row = storedApplication.parse(record.doc);
              return {
                id: record.id,
                revision: row._revision,
                ...applicantView(row),
                ...row.application,
              };
            }),
          };
        });
      },
    }),
    defineOp({
      name: "tancommerceDecideSellerApplication",
      method: "POST",
      access: "public",
      description: "Approve or decline a pending seller application.",
      input: z.strictObject({
        id: z.string().regex(/^[a-f0-9]{64}$/),
        revision: z.int().positive(),
        status: z.enum(["approved", "declined"]),
      }),
      async run(input, ctx) {
        const request = requestFor(ctx);
        const { getCheckoutStorage } = await import("./checkout-store.ts");
        const result = await (
          await getCheckoutStorage()
        ).transaction(async (tx) => {
          const actor = await staff(tx, ctx, request, "decide");
          const existing = await tx.getDocument(collection, input.id);
          if (!existing || existing.deletedAt || existing.doc.marketplaceId !== marketplaceId) {
            throw new CmsError("Seller application not found.", "NOT_FOUND");
          }
          const row = storedApplication.parse(existing.doc);
          if (row.status !== "pending") {
            throw new CmsError("Seller application was already decided.", "CONFLICT");
          }
          const document = await putTransactionalDocument({
            tx,
            collection,
            id: input.id,
            title: row.displayName,
            existing,
            expectedRevision: input.revision,
            document: {
              status: input.status,
              application: {
                ...row.application,
                decision: { actor, at: new Date().toISOString() },
              },
            },
          });
          await queueEmail(tx, input.id, input.status);
          return applicantView(storedApplication.parse(document));
        });
        if (config.emailNotifications) {
          kickDispatch();
        }
        return result;
      },
    }),
  ] as const;
}
