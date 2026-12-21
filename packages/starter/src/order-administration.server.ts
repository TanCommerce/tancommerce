import { hasPermission } from "@tanstack/cms-core";
import type { CmsSession } from "@tanstack/cms-core";
import { getStorage } from "@tanstack/cms-core/server";
import type { WhereClause } from "@tanstack/cms-core/storage";
import type { TanCommerceOptions } from "tancommerce";

type StarterOrderAdministration = NonNullable<TanCommerceOptions["orderAdministration"]>;

function canReadOrders(session: CmsSession) {
  return Boolean(
    session.isAuthenticated &&
    session.user &&
    session.role &&
    hasPermission(session, "content.read"),
  );
}

/** Single-store reference authorization. Multi-tenant hosts must supply tenant-scoped callbacks. */
export const starterOrderAdministration = {
  async listAuthorizedOrders({
    session,
    cursor,
    limit,
    status,
    search,
    placedAtFrom,
    placedAtBefore,
  }) {
    if (!canReadOrders(session)) {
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
    if (placedAtFrom) {
      where.push({ field: "placedAt", op: "gte", value: placedAtFrom, scalar: true });
    }
    if (placedAtBefore) {
      where.push({ field: "placedAt", op: "lt", value: placedAtBefore, scalar: true });
    }
    const terms = search?.trim().split(/\s+/).filter(Boolean);
    const page = await storage.queryDocuments({
      collections: ["order"],
      where,
      sort: { field: "id", dir: "asc" },
      limit: limit + 1,
      ...(terms?.length ? { textQuery: { fields: ["orderNumber"], terms } } : null),
    });
    const rows = page.items.slice(0, limit);
    return {
      orderIds: rows.map(({ id }) => id),
      nextCursor: page.items.length > limit ? (rows.at(-1)?.id ?? null) : null,
    };
  },
  async authorize({ session, transaction, orderId }) {
    if (!canReadOrders(session)) {
      return false;
    }
    const order = await transaction.getDocument("order", orderId);
    return Boolean(order && !order.deletedAt && order.doc.published !== true);
  },
} satisfies StarterOrderAdministration;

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
