import { adminPath, hasPermission } from "@tanstack/cms-core";
import type { CmsSession } from "@tanstack/cms-core";
import { getStorage } from "@tanstack/cms-core/server";
import type { WhereClause } from "@tanstack/cms-core/storage";
import type { TanCommerceOptions } from "tancommerce";

type StarterOrderAdministration = NonNullable<TanCommerceOptions["orderAdministration"]>;
type StarterOrderListInput = Omit<
  Parameters<StarterOrderAdministration["listAuthorizedOrders"]>[0],
  "request"
> & {
  paymentStatus?: string;
  salesChannel?: "online" | "pos";
  currency?: string;
  amountMin?: number;
  amountMax?: number;
};
type StarterOrderAuthorizeInput = Omit<
  Parameters<StarterOrderAdministration["authorize"]>[0],
  "request"
>;

function canReadOrders(session: CmsSession) {
  return Boolean(
    session.isAuthenticated &&
    session.user &&
    session.role &&
    !session.agent &&
    !session.scope?.apiKeyId &&
    (!session.scope?.collections || session.scope.collections.includes("order")) &&
    hasPermission(session, "content.read"),
  );
}

async function listAuthorizedStarterOrders({
  session,
  cursor,
  limit,
  status,
  paymentStatus,
  salesChannel,
  currency,
  amountMin,
  amountMax,
  search,
  sort,
  placedAtFrom,
  placedAtBefore,
  paymentWindow,
  completedWindow,
  refundActivity,
}: StarterOrderListInput) {
  if (
    !canReadOrders(session) ||
    (sort === "recent" && session.role !== "admin" && session.role !== "editor")
  ) {
    return { orderIds: [], nextCursor: null };
  }
  const storage = await getStorage();
  const where: Array<WhereClause> = [];
  if (cursor) {
    where.push({ field: "id", op: "gt", value: cursor, scalar: true });
  }
  if (status) {
    where.push({ field: "status", op: "eq", value: status, scalar: true });
  }
  if (paymentStatus) {
    where.push({ field: "paymentStatus", op: "eq", value: paymentStatus, scalar: true });
  }
  if (salesChannel) {
    const channel = { field: "salesChannel", op: "eq", value: salesChannel, scalar: true } as const;
    where.push(
      salesChannel === "online"
        ? { or: [channel, { field: "salesChannel", op: "exists", value: false }] }
        : channel,
    );
  }
  if (currency) {
    where.push({ field: "currency", op: "eq", value: currency, scalar: true });
  }
  if (amountMin !== undefined) {
    where.push({ field: "amount", op: "gte", value: amountMin, scalar: true });
  }
  if (amountMax !== undefined) {
    where.push({ field: "amount", op: "lte", value: amountMax, scalar: true });
  }
  if (placedAtFrom) {
    where.push({ field: "placedAt", op: "gte", value: placedAtFrom, scalar: true });
  }
  if (placedAtBefore) {
    where.push({ field: "placedAt", op: "lt", value: placedAtBefore, scalar: true });
  }
  if (paymentWindow) {
    const { from, through } = paymentWindow;
    where.push(
      {
        field: "paymentStatus",
        op: "in",
        value: ["paid", "partially_refunded", "refunded"],
        scalar: true,
      },
      {
        or: [
          {
            and: [
              { field: "paidAt", op: "gte", value: from, scalar: true },
              { field: "paidAt", op: "lte", value: through, scalar: true },
            ],
          },
          {
            and: [
              {
                or: [
                  { field: "paidAt", op: "exists", value: false, scalar: true },
                  { field: "paidAt", op: "eq", value: "", scalar: true },
                ],
              },
              { field: "placedAt", op: "gte", value: from, scalar: true },
              { field: "placedAt", op: "lte", value: through, scalar: true },
            ],
          },
        ],
      },
    );
  }
  if (completedWindow) {
    where.push(
      { field: "completedAt", op: "gte", value: completedWindow.from, scalar: true },
      { field: "completedAt", op: "lte", value: completedWindow.through, scalar: true },
    );
  }
  if (refundActivity) {
    where.push({
      or: [
        { field: "refundedAmount", op: "gt", value: 0, scalar: true },
        { field: "refundLedger", op: "exists", value: true, scalar: true },
      ],
    });
  }
  const terms = search?.trim().split(/\s+/).filter(Boolean);
  const searchFields =
    session.role === "admin" || session.role === "editor"
      ? ["orderNumber", "customerEmail"]
      : ["orderNumber"];
  const page = await storage.queryDocuments({
    collections: ["order"],
    where,
    sort: sort === "recent" ? { field: "placedAt", dir: "desc" } : { field: "id", dir: "asc" },
    limit: sort === "recent" ? limit : limit + 1,
    ...(terms?.length ? { textQuery: { fields: searchFields, terms } } : null),
  });
  const rows = page.items.slice(0, limit);
  return {
    orderIds: rows.map(({ id }) => id),
    nextCursor: page.items.length > limit ? (rows.at(-1)?.id ?? null) : null,
  };
}

async function authorizeStarterOrder(input: StarterOrderAuthorizeInput) {
  if (!canReadOrders(input.session)) {
    return false;
  }
  const order = await input.transaction.getDocument("order", input.orderId);
  return Boolean(order && !order.deletedAt && order.doc.published !== true);
}

/** Single-store reference authorization. Multi-tenant hosts must supply tenant-scoped callbacks. */
export const starterOrderAdministration = {
  async listAuthorizedOrders(input) {
    return listAuthorizedStarterOrders(input);
  },
  async authorize(input) {
    return authorizeStarterOrder(input);
  },
} satisfies StarterOrderAdministration;

const starterReportOrigin = () =>
  process.env.TANCOMMERCE_APP_ORIGIN ??
  ((import.meta.env?.DEV ?? false) ? "http://localhost:3000" : undefined);

/**
 * Single-store reference callbacks for staff-owned background sales CSVs.
 * The host must provide a fresh staff identity resolver; CMS exposes request
 * session resolution, which cannot safely impersonate a queued requester.
 */
export function starterOrderAdministrationWithBackgroundExport(
  resolveStaffSession: NonNullable<
    StarterOrderAdministration["backgroundExport"]
  >["resolveStaffSession"],
) {
  return {
    ...starterOrderAdministration,
    backgroundExport: {
      resolveStaffSession,
      async listAuthorizedOrders({ session, cursor, limit, placedAtFrom, placedAtBefore }) {
        return listAuthorizedStarterOrders({
          session,
          cursor,
          limit,
          placedAtFrom,
          placedAtBefore,
        });
      },
      async listFilteredOrders(input) {
        return listAuthorizedStarterOrders(input);
      },
      async authorize({ session, transaction, orderId }) {
        return authorizeStarterOrder({
          session,
          transaction,
          orderId,
        });
      },
      urlForJob(jobId) {
        const origin = starterReportOrigin();
        if (!origin) {
          throw new Error(
            "Set TANCOMMERCE_APP_ORIGIN to enable background product report exports.",
          );
        }
        const url = new URL(adminPath("/product-sales-report"), origin);
        url.searchParams.set("exportJob", jobId);
        return url.toString();
      },
      urlForCategoryJob(jobId) {
        const origin = starterReportOrigin();
        if (!origin) {
          throw new Error(
            "Set TANCOMMERCE_APP_ORIGIN to enable background category report exports.",
          );
        }
        const url = new URL(adminPath("/category-sales-report"), origin);
        url.searchParams.set("exportJob", jobId);
        return url.toString();
      },
      urlForOrderJob(jobId) {
        const origin = starterReportOrigin();
        if (!origin) {
          throw new Error("Set TANCOMMERCE_APP_ORIGIN to enable background order exports.");
        }
        const url = new URL(adminPath("/orders"), origin);
        url.searchParams.set("exportJob", jobId);
        return url.toString();
      },
      urlForDownloadJob(jobId) {
        const origin = starterReportOrigin();
        if (!origin) {
          throw new Error(
            "Set TANCOMMERCE_APP_ORIGIN to enable background downloads report exports.",
          );
        }
        const url = new URL(adminPath("/download-report"), origin);
        url.searchParams.set("exportJob", jobId);
        return url.toString();
      },
    },
  } satisfies StarterOrderAdministration;
}

export const starterPaymentExceptions = {
  async listAuthorizedOrders({ session, request, cursor, limit }) {
    if (
      !canReadOrders(session) ||
      session.agent ||
      session.scope?.apiKeyId ||
      (session.scope?.collections && !session.scope.collections.includes("order"))
    ) {
      return { orderIds: [], nextCursor: null };
    }
    return starterOrderAdministration.listAuthorizedOrders({ session, request, cursor, limit });
  },
  async authorize({ session, request, transaction, orderId, action }) {
    if (
      !canReadOrders(session) ||
      session.agent ||
      session.scope?.apiKeyId ||
      (session.scope?.collections && !session.scope.collections.includes("order")) ||
      (action === "acknowledge" && !hasPermission(session, "content.publish"))
    ) {
      return false;
    }
    return starterOrderAdministration.authorize({ session, request, transaction, orderId });
  },
} satisfies NonNullable<TanCommerceOptions["paymentException"]>;

export const starterOrderRefunds = {
  async authorize({ session, request, transaction, orderId }) {
    if (
      session.agent ||
      session.scope?.apiKeyId ||
      !hasPermission(session, "content.publish") ||
      (session.scope?.collections && !session.scope.collections.includes("order"))
    ) {
      return false;
    }
    return starterOrderAdministration.authorize({ session, request, transaction, orderId });
  },
} satisfies NonNullable<TanCommerceOptions["orderRefunds"]>;
