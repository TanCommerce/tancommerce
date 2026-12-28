import { createHash } from "node:crypto";
import { CmsError, defineOp } from "@tanstack/cms-core";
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
const fields = z.strictObject({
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
    description: fields.shape.description,
    sellerSubject: identity,
    verifiedEmail: applicantIdentity.shape.verifiedEmail,
    decision: z.object({ actor: identity, at: z.iso.datetime() }).optional(),
  }),
});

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
}

function applicantView(row: z.infer<typeof storedApplication>) {
  return {
    displayName: row.displayName,
    description: row.application.description,
    status: row.status,
    createdAt: row.createdAt,
  };
}

export function marketplaceSellerApplicationOps(config: MarketplaceSellerApplicationConfig) {
  const marketplaceId = identity.parse(config.marketplaceId);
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
        return (await getCheckoutStorage()).transaction(async (tx) => {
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
              row.application.description !== input.description
            ) {
              throw new CmsError("A seller application already exists.", "CONFLICT");
            }
            return applicantView(row);
          }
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
              displayName: input.displayName,
              application: { ...binding, description: input.description },
            },
          });
          return applicantView(storedApplication.parse(document));
        });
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
        return (await getCheckoutStorage()).transaction(async (tx) => {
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
          return applicantView(storedApplication.parse(document));
        });
      },
    }),
  ] as const;
}
