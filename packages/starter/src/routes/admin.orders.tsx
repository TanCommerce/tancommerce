import { AdminOrderDetailsEmail } from "../admin-order-details-email.tsx";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { hasPermission } from "@tanstack/cms-core";
import { AdminShell } from "@tanstack/cms-ui-react/primitives";
import { useCallback, useRef, useState, useSyncExternalStore } from "react";
import type { FormEvent } from "react";
import { z } from "zod";
import { formatMoney } from "tancommerce/money";
import { AdminDataTable } from "../admin-data-table.tsx";
import { AdminOrderLineDescriptions } from "../admin-order-line-descriptions.tsx";
import { AdminOrderFulfillment } from "../admin-order-fulfillment.tsx";
import { AdminOrderReference } from "../admin-order-reference.tsx";
import { AdminOrderSummaryExport } from "../admin-order-summary-export.tsx";
import { AdminDownloadAccess, adminDownloadGrantsSchema } from "../admin-download-access.tsx";
import { AdminBulkDownloadRegeneration } from "../admin-bulk-download-regeneration.tsx";
import { AdminBulkOrderDetails } from "../admin-bulk-order-details.tsx";

import { cmsCheckoutRequest } from "../checkout-host.ts";
import { checkoutCommand, privateHeaders } from "../checkout-client.ts";
import "../admin-commerce.css";

const orderStatuses = [
  "pending",
  "on-hold",
  "processing",
  "paid",
  "fulfilled",
  "cancelled",
  "refunded",
  "partially_refunded",
] as const;
const paymentStatuses = [
  "unpaid",
  "authorized",
  "paid",
  "no_payment_required",
  "failed",
  "refunded",
  "partially_refunded",
] as const;
const supportsOrderListFilters = true;

const searchSchema = z.object({
  status: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.enum(orderStatuses).optional(),
  ),
  paymentStatus: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.enum(paymentStatuses).optional(),
  ),
  salesChannel: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.enum(["online", "pos"]).optional(),
  ),
  placedFrom: z.union([z.iso.date(), z.literal("")]).optional(),
  placedThrough: z.union([z.iso.date(), z.literal("")]).optional(),
  currency: z.string().trim().max(3).optional(),
  minTotal: z.string().trim().max(24).optional(),
  maxTotal: z.string().trim().max(24).optional(),
  q: z.string().max(100).optional(),
  reportStartDate: z.iso.date().optional(),
  reportEndDate: z.iso.date().optional(),
  cursor: z.string().min(1).max(1024).optional(),
  notesCursor: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z#[a-f0-9]{64}$/)
    .optional(),
  customerNotesCursor: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z#[a-f0-9]{64}$/)
    .optional(),
  orderId: z.string().min(1).max(256).optional(),
  exportJob: z.uuid().optional(),
});
const orderSummary = z.object({
  orderId: z.string(),
  orderNumber: z.string(),
  status: z.enum(orderStatuses),
  paymentStatus: z.enum(paymentStatuses),
  fulfillmentStatus: z.enum(["ready", "exception"]),
  amount: z.int().nonnegative(),
  refundedAmount: z.int().nonnegative().default(0),
  currency: z.string().regex(/^[A-Z]{3}$/),
  itemCount: z.int().nonnegative(),
  fulfillmentBlockedByDispute: z.literal(true).optional(),
});
const carrierBooking = z.object({
  packageId: z.string(),
  carrier: z.enum(["chowdeck-relay", "fez-delivery"]),
  shipment: z
    .object({
      reference: z.string(),
      status: z.string(),
      trackingUrl: z.url({ protocol: /^https$/ }).optional(),
    })
    .optional(),
});
const orderDetail = orderSummary.extend({
  stripeDisputeBalance: z
    .object({
      lostAmount: z.int().nonnegative(),
      netCollectedAmount: z.int().nonnegative(),
    })
    .optional(),
  shippingStreet: z.object({ line1: z.string(), line2: z.string().optional() }).optional(),
  shippingDestination: z
    .object({
      country: z.string(),
      region: z.string().optional(),
      postcode: z.string().optional(),
      city: z.string().optional(),
    })
    .optional(),
  pickup: z
    .object({
      location: z.string().optional(),
      instructions: z.string().optional(),
      hours: z.string().optional(),
    })
    .optional(),
  stripeDisputes: z
    .array(
      z.object({
        disputeId: z.string().regex(/^du_[a-zA-Z0-9]+$/),
        status: z.string(),
        reason: z.string().optional(),
        amount: z.int().positive(),
        currency: z.string().regex(/^[A-Z]{3}$/),
        evidenceDueAt: z.iso.datetime().optional(),
      }),
    )
    .nullable()
    .optional(),
  refundHistory: z
    .array(
      z.object({
        requestId: z.uuid(),
        amount: z.int().positive(),
        method: z.enum(["manual", "stripe"]),
        requestedAt: z.int().positive(),
        refundedAt: z.int().positive().optional(),
        reason: z.string().optional(),
      }),
    )
    .optional(),
  fulfillments: z
    .array(
      z.object({
        requestId: z.uuid(),
        voided: z.object({ requestId: z.uuid() }).optional(),
        lines: z.array(z.object({ variantId: z.string(), quantity: z.int().positive() })),
        tracking: z
          .object({
            carrier: z.string(),
            number: z.string(),
            url: z.url({ protocol: /^https$/ }).optional(),
          })
          .optional(),
      }),
    )
    .optional(),
  shipmentPackages: z
    .array(
      z.object({
        id: z.string(),
        amount: z.int().nonnegative(),
        carrier: z.enum(["chowdeck-relay", "fez-delivery"]).optional(),
        booking: carrierBooking.optional(),
      }),
    )
    .optional(),
  refundMethod: z
    .enum(["manual_offline", "stripe", "marketplace", "unsupported"])
    .default("unsupported"),
  customerEmail: z.email().optional(),
  customerNote: z.string().max(1000).optional(),
  revision: z.int().positive().optional(),
  merchantReference: z.string().max(120).optional(),
  costTotal: z.int().nonnegative().nullable().default(null),
  refundedCostTotal: z.int().nonnegative().nullable().default(null),
  items: z.array(
    z.object({
      variantId: z.string(),
      quantity: z.int().positive(),
      backorderedQuantity: z.int().positive().optional(),
      unitAmount: z.int().nonnegative(),
      unitCostAmount: z.int().nonnegative().nullable().optional(),
      descriptions: z
        .array(
          z.object({
            label: z.string().min(1).max(200),
            value: z.string().max(10_000),
          }),
        )
        .max(100)
        .optional(),
      refundedQuantity: z.int().nonnegative().default(0),
      costAmount: z.int().nonnegative().nullable().default(null),
      refundedCostAmount: z.int().nonnegative().nullable().default(null),
    }),
  ),
  refundComponents: z
    .object({
      required: z.boolean(),
      items: z.array(
        z.object({
          variantId: z.string(),
          quantity: z.int().positive(),
          amount: z.int().positive(),
          taxAmount: z.int().nonnegative(),
          sourceQuantity: z.int().positive(),
          sourceAmount: z.int().nonnegative(),
          closeRoundingResidue: z.boolean(),
        }),
      ),
      shipping: z
        .object({ amount: z.int().positive(), taxAmount: z.int().nonnegative() })
        .optional(),
      fees: z.array(
        z.object({
          id: z.string(),
          name: z.string(),
          amount: z.int().positive(),
          taxAmount: z.int().nonnegative(),
        }),
      ),
    })
    .optional(),
});
const orderPage = z.object({ items: z.array(orderSummary), nextCursor: z.string().nullable() });
const orderStatusReport = z.object({
  startDate: z.iso.date(),
  endDate: z.iso.date(),
  timeZone: z.string(),
  orderCount: z.int().nonnegative(),
  byStatus: z.array(z.object({ status: z.enum(orderStatuses), count: z.int().nonnegative() })),
  byPaymentStatus: z.array(
    z.object({ paymentStatus: z.enum(paymentStatuses), count: z.int().nonnegative() }),
  ),
  orderMoneyByCurrency: z.array(
    z.object({
      currency: z.string().regex(/^[A-Z]{3}$/),
      orderTotalAmount: z.int().nonnegative(),
      recordedRefundAmount: z.int().nonnegative(),
      netAfterRecordedRefunds: z.int().nonnegative(),
      stripeDisputeLostAmount: z.int().nonnegative(),
      netAfterRefundsAndDisputes: z.int().nonnegative(),
    }),
  ),
  shippingSummary: z.object({
    startDate: z.iso.date(),
    endDate: z.iso.date(),
    timeZone: z.string(),
    dateBasis: z.literal("order_placement"),
    refundsDateBasis: z.literal("original_order_placement"),
    ordersIncluded: z.int().nonnegative(),
    ordersMissingShippingSnapshot: z.int().nonnegative(),
    ordersMissingRefundAllocation: z.int().nonnegative(),
    complete: z.boolean(),
    byCurrency: z.array(
      z.object({
        currency: z.string().regex(/^[A-Z]{3}$/),
        shippingAmount: z.int().nonnegative(),
        recordedShippingRefundAmount: z.int().nonnegative(),
        netShippingAmount: z.int().nonnegative(),
      }),
    ),
  }),
});
const fulfillmentResult = z.object({ status: z.enum(["fulfilled", "already_fulfilled"]) });
const refundComponentSelection = z
  .strictObject({
    items: z
      .array(
        z.strictObject({
          variantId: z.string().min(1).max(256),
          quantity: z.int().positive().safe().optional(),
        }),
      )
      .max(500),
    shipping: z.boolean(),
    fees: z.array(z.string().min(1).max(256)).max(100),
    shippingAmount: z.int().positive().safe().optional(),
    feeAmounts: z
      .array(z.strictObject({ id: z.string().min(1).max(256), amount: z.int().positive().safe() }))
      .max(100)
      .optional(),
  })
  .superRefine((selection, context) => {
    if (selection.items.length === 0 && !selection.shipping && selection.fees.length === 0) {
      context.addIssue({ code: "custom", message: "Choose at least one order component." });
    }
  });

function refundItemAmountForQuantity(
  item: {
    amount: number;
    quantity: number;
    sourceAmount: number;
    sourceQuantity: number;
    closeRoundingResidue: boolean;
  },
  quantity: number,
) {
  if (quantity === item.quantity && item.closeRoundingResidue) {
    return item.amount;
  }
  const divisor = BigInt(item.sourceQuantity);
  const amount = (BigInt(item.sourceAmount) * BigInt(quantity) * 2n + divisor) / (divisor * 2n);
  return Math.min(item.amount, Number(amount));
}

function parseRefundItemQuantity(value: string | undefined, remainingQuantity: number) {
  const raw = value ?? String(remainingQuantity);
  if (!/^[1-9]\d*$/.test(raw)) {
    return null;
  }
  const quantity = Number(raw);
  return Number.isSafeInteger(quantity) && quantity <= remainingQuantity ? quantity : null;
}
const orderRefundResult = z.object({
  status: z.enum(["recorded", "failed", "pending", "unknown"]),
  duplicate: z.boolean(),
  amount: z.int().positive(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  refundedAmount: z.int().nonnegative(),
  remainingAmount: z.int().nonnegative(),
  paymentStatus: z.enum(["paid", "partially_refunded", "refunded"]),
  restockStatus: z.enum(["pending", "completed", "failed"]).optional(),
  restocked: z.boolean().optional(),
  providerStatus: z
    .enum(["pending", "requires_action", "succeeded", "failed", "canceled"])
    .optional(),
});
const pendingAdminRefundSchema = z
  .strictObject({
    method: z.enum(["manual_offline", "stripe"]),
    requestId: z.uuid(),
    amount: z.int().positive().safe(),
    components: refundComponentSelection.optional(),
    restock: z.boolean().optional(),
    reason: z.string().trim().min(1).max(500).optional(),
    externalReference: z.string().trim().min(1).max(256).optional(),
  })
  .refine((value) => value.method !== "manual_offline" || Boolean(value.externalReference));
const orderNote = z.object({
  noteId: z.string().regex(/^[a-f0-9]{64}$/),
  orderId: z.string(),
  authorId: z.string(),
  note: z.string(),
  createdAt: z.iso.datetime(),
});
const orderNotePage = z.object({ items: z.array(orderNote), nextCursor: z.string().nullable() });
const addOrderNoteResult = z.object({
  status: z.enum(["added", "already_added"]),
  note: orderNote,
});
const customerOrderNote = z.object({
  noteId: z.string().regex(/^[a-f0-9]{64}$/),
  orderId: z.string(),
  authorId: z.string(),
  note: z.string(),
  createdAt: z.iso.datetime(),
});
const customerOrderNotePage = z.object({
  items: z.array(customerOrderNote),
  nextCursor: z.string().nullable(),
});
const addCustomerOrderNoteResult = z.object({
  status: z.enum(["queued", "already_queued"]),
  note: customerOrderNote,
});

async function loadOrderStatusReport(request: Request, startDate?: string, endDate?: string) {
  if (!startDate && !endDate) {
    return { report: null, reportUnavailable: false };
  }
  if (!startDate || !endDate) {
    return { report: null, reportUnavailable: true };
  }
  try {
    const response = await cmsCheckoutRequest(request, "tancommerceGetOrderStatusReport", {
      startDate,
      endDate,
    });
    if (!response.ok) {
      return { report: null, reportUnavailable: true };
    }
    const body: unknown = await response.json();
    const parsed = z.object({ result: orderStatusReport }).safeParse(body);
    return parsed.success
      ? { report: parsed.data.result, reportUnavailable: false }
      : { report: null, reportUnavailable: true };
  } catch {
    return { report: null, reportUnavailable: true };
  }
}

async function completeAdminOrder(orderId: string) {
  const response = await fetch("/api/cms/v1/ops/tancommerceMarkAdminOrderFulfilled", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    cache: "no-store",
    body: JSON.stringify({ orderId }),
  });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error("Order completion was denied or unavailable.");
  }
  return z.object({ result: fulfillmentResult }).parse(body).result;
}

class AdminOrderRefundError extends Error {
  readonly ambiguous: boolean;

  constructor(ambiguous: boolean) {
    super("The refund result could not be confirmed.");
    this.ambiguous = ambiguous;
  }
}

async function submitAdminOrderRefund(
  operation: "tancommerceRecordManualOrderRefund" | "tancommerceRequestStripeOrderRefund",
  input: {
    orderId: string;
    requestId: string;
    amount: number;
    reason?: string;
    externalReference?: string;
  },
) {
  let response: Response;
  try {
    response = await fetch("/api/cms/v1/ops/" + operation, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      cache: "no-store",
      body: JSON.stringify(input),
    });
  } catch {
    throw new AdminOrderRefundError(true);
  }
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    throw new AdminOrderRefundError(
      response.status === 408 ||
        response.status >= 500 ||
        (operation === "tancommerceRequestStripeOrderRefund" && response.status === 409),
    );
  }
  return z.object({ result: orderRefundResult }).parse(body).result;
}

type PendingAdminRefund = {
  method: "manual_offline" | "stripe";
  requestId: string;
  amount: number;
  components?: z.infer<typeof refundComponentSelection>;
  restock?: boolean;
  reason?: string;
  externalReference?: string;
};

function adminOrderRefundStorageKey(userId: string, orderId: string) {
  return `tancommerce:admin-order-refund:${encodeURIComponent(userId)}:${encodeURIComponent(orderId)}`;
}

const refundRecoveryLoading = "__tancommerce_refund_recovery_loading__";
const refundStorageSubscribers = new Map<string, Set<() => void>>();

function subscribeToRefundStorage(key: string | null, listener: () => void) {
  if (!key) {
    return () => undefined;
  }
  const subscribers = refundStorageSubscribers.get(key) ?? new Set();
  subscribers.add(listener);
  refundStorageSubscribers.set(key, subscribers);
  return () => {
    subscribers.delete(listener);
    if (subscribers.size === 0) {
      refundStorageSubscribers.delete(key);
    }
  };
}

function notifyRefundStorage(key: string) {
  refundStorageSubscribers.get(key)?.forEach((listener) => listener());
}

function readPendingAdminRefundRaw(key: string | null): string | null {
  if (!key) {
    return null;
  }
  try {
    return window.sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function parsePendingAdminRefund(raw: string | null): PendingAdminRefund | null {
  if (!raw) {
    return null;
  }
  try {
    const parsed = pendingAdminRefundSchema.safeParse(JSON.parse(raw) as unknown);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function writePendingAdminRefund(key: string, request: PendingAdminRefund) {
  try {
    window.sessionStorage.setItem(key, JSON.stringify(request));
    notifyRefundStorage(key);
    return true;
  } catch {
    return false;
  }
}

function clearPendingAdminRefund(key: string) {
  try {
    window.sessionStorage.removeItem(key);
    notifyRefundStorage(key);
  } catch {
    // The in-memory state still clears when browser storage is unavailable.
  }
}

async function addAdminOrderNote(orderId: string, requestId: string, note: string) {
  const response = await fetch("/api/cms/v1/ops/tancommerceAddAdminOrderNote", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    cache: "no-store",
    body: JSON.stringify({ orderId, requestId, note }),
  });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error("The internal order note was denied or unavailable.");
  }
  return z.object({ result: addOrderNoteResult }).parse(body).result;
}

async function addAdminCustomerOrderNote(orderId: string, requestId: string, note: string) {
  const response = await fetch("/api/cms/v1/ops/tancommerceAddAdminCustomerOrderNote", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    cache: "no-store",
    body: JSON.stringify({ orderId, requestId, note }),
  });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error("The customer order note was denied or unavailable.");
  }
  return z.object({ result: addCustomerOrderNoteResult }).parse(body).result;
}

const load = createServerFn({ method: "GET" })
  .validator(searchSchema)
  .handler(async ({ data }) => {
    const { hasStorefrontOrderWithdrawal } = await import("../checkout-server.ts");
    const reporting = {
      ...(await loadOrderStatusReport(getRequest(), data.reportStartDate, data.reportEndDate)),
      withdrawalEnabled: hasStorefrontOrderWithdrawal(),
    };
    const listResponse = await cmsCheckoutRequest(getRequest(), "tancommerceListAdminOrders", {
      status: data.status,
      ...(supportsOrderListFilters
        ? {
            paymentStatus: data.paymentStatus,
            salesChannel: data.salesChannel,
            placedFrom: data.placedFrom || undefined,
            placedThrough: data.placedThrough || undefined,
            currency: data.currency || undefined,
            minTotal: data.minTotal || undefined,
            maxTotal: data.maxTotal || undefined,
          }
        : null),
      search: data.q?.trim() || undefined,
      cursor: data.cursor,
      limit: 25,
    });
    const filterError = listResponse.status === 400;
    if (!listResponse.ok && !filterError) {
      return null;
    }
    const listBody: unknown = filterError
      ? { result: { items: [], nextCursor: null } }
      : await listResponse.json();
    const parsedPage = z.object({ result: orderPage }).safeParse(listBody);
    if (!parsedPage.success) {
      return null;
    }
    if (!data.orderId) {
      return {
        page: parsedPage.data.result,
        filterError,
        detail: null,
        detailUnavailable: false,
        notes: null,
        notesUnavailable: false,
        customerNotes: null,
        customerNotesUnavailable: false,
        ...reporting,
      };
    }
    const detailResponse = await cmsCheckoutRequest(getRequest(), "tancommerceGetAdminOrder", {
      orderId: data.orderId,
    });
    if (!detailResponse.ok) {
      return {
        page: parsedPage.data.result,
        filterError,
        detail: null,
        detailUnavailable: true,
        notes: null,
        notesUnavailable: false,
        customerNotes: null,
        customerNotesUnavailable: false,
        ...reporting,
      };
    }
    const detailBody: unknown = await detailResponse.json();
    const parsedDetail = z.object({ result: orderDetail }).safeParse(detailBody);
    if (!parsedDetail.success) {
      return {
        page: parsedPage.data.result,
        filterError,
        detail: null,
        detailUnavailable: true,
        notes: null,
        notesUnavailable: false,
        customerNotes: null,
        customerNotesUnavailable: false,
        ...reporting,
      };
    }
    const notesResponse = await cmsCheckoutRequest(getRequest(), "tancommerceListAdminOrderNotes", {
      orderId: data.orderId,
      cursor: data.notesCursor,
      limit: 50,
    });
    const notesBody: unknown = notesResponse.ok
      ? await notesResponse.json().catch(() => null)
      : null;
    const parsedNotes = z.object({ result: orderNotePage }).safeParse(notesBody);
    const customerNotesResponse = await cmsCheckoutRequest(
      getRequest(),
      "tancommerceListAdminCustomerOrderNotes",
      { orderId: data.orderId, cursor: data.customerNotesCursor, limit: 50 },
    );
    const customerNotesBody: unknown = customerNotesResponse.ok
      ? await customerNotesResponse.json().catch(() => null)
      : null;
    const parsedCustomerNotes = z
      .object({ result: customerOrderNotePage })
      .safeParse(customerNotesBody);
    const downloadResponse = await cmsCheckoutRequest(
      getRequest(),
      "tancommerceListAdminDownloadGrants",
      { orderId: data.orderId },
    );
    const downloadBody: unknown = downloadResponse.ok
      ? await downloadResponse.json().catch(() => null)
      : null;
    const parsedDownloads = z.object({ result: adminDownloadGrantsSchema }).safeParse(downloadBody);
    return {
      page: parsedPage.data.result,
      filterError,
      detail: parsedDetail.data.result,
      detailUnavailable: false,
      notes: parsedNotes.success ? parsedNotes.data.result : null,
      notesUnavailable: !parsedNotes.success,
      customerNotes: parsedCustomerNotes.success ? parsedCustomerNotes.data.result : null,
      customerNotesUnavailable: !parsedCustomerNotes.success,
      downloadGrants: parsedDownloads.success ? parsedDownloads.data.result : null,
      ...reporting,
    };
  });

export const Route = createFileRoute("/admin/orders")({
  validateSearch: searchSchema,
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) => load({ data: deps }),
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Orders · Admin" }] }),
  component: AdminOrders,
});

function OrderShipments({
  order,
  canBook,
  canRefresh,
}: {
  order: z.infer<typeof orderDetail>;
  canBook: boolean;
  canRefresh: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string>();
  const [message, setMessage] = useState("");
  const packages = order.shipmentPackages;
  if (!packages?.length) {
    return null;
  }

  async function update(packageId: string, booked: boolean) {
    setBusy(packageId);
    try {
      const result = await checkoutCommand(
        booked ? "tancommerceRefreshOrderShipment" : "tancommerceBookOrderShipment",
        { orderId: order.orderId, packageId },
        carrierBooking,
      );
      setMessage(
        result.shipment
          ? "Shipment status updated."
          : "Booking outcome is pending. Refresh tracking to reconcile it.",
      );
      await router.invalidate();
    } catch {
      setMessage("The shipment could not be updated.");
    } finally {
      setBusy(undefined);
    }
  }

  return (
    <section aria-labelledby="order-shipments-title">
      <h3 id="order-shipments-title">Shipments</h3>
      <p role="status">{message}</p>
      <ul>
        {packages.map(({ id, amount, booking, carrier }) => (
          <li key={id}>
            {id} · {formatMoney({ amount, currency: order.currency })} ·{" "}
            {booking?.shipment?.status ??
              (booking
                ? "Awaiting carrier confirmation"
                : carrier
                  ? "Ready to book"
                  : "Merchant fulfillment")}
            {booking?.shipment?.trackingUrl && (
              <>
                {" "}
                ·{" "}
                <a href={booking.shipment.trackingUrl} rel="noreferrer">
                  Track shipment
                </a>
              </>
            )}
            {((booking && canRefresh) || (!booking && canBook && carrier)) && (
              <>
                {" "}
                <button
                  type="button"
                  disabled={busy !== undefined}
                  onClick={() => void update(id, Boolean(booking))}
                >
                  {booking ? "Refresh tracking" : "Book shipment"}
                </button>
              </>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function AdminOrders() {
  const result = Route.useLoaderData();
  const search = Route.useSearch();
  const { session } = Route.useRouteContext();
  const router = useRouter();
  const [bulkSelection, setBulkSelection] = useState<Array<string>>([]);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkMessage, setBulkMessage] = useState("");
  const [completionBusy, setCompletionBusy] = useState(false);
  const [completionMessage, setCompletionMessage] = useState("");
  const [noteText, setNoteText] = useState("");
  const [noteBusy, setNoteBusy] = useState(false);
  const [noteMessage, setNoteMessage] = useState("");
  const noteRequest = useRef<{ text: string; id: string } | null>(null);
  const [customerNoteText, setCustomerNoteText] = useState("");
  const [customerNoteBusy, setCustomerNoteBusy] = useState(false);
  const [customerNoteMessage, setCustomerNoteMessage] = useState("");
  const customerNoteRequest = useRef<{ text: string; id: string } | null>(null);
  const [refundAmount, setRefundAmount] = useState("");
  const [refundComponentMode, setRefundComponentMode] = useState(false);
  const [selectedRefundItems, setSelectedRefundItems] = useState<Array<string>>([]);
  const [selectedRefundItemQuantities, setSelectedRefundItemQuantities] = useState<
    Record<string, string>
  >({});
  const [selectedRefundShipping, setSelectedRefundShipping] = useState(false);
  const [selectedRefundFees, setSelectedRefundFees] = useState<Array<string>>([]);
  const [refundShippingAmount, setRefundShippingAmount] = useState<string | undefined>();
  const [refundFeeAmounts, setRefundFeeAmounts] = useState<Record<string, string>>({});
  const [restockRefundItems, setRestockRefundItems] = useState(false);
  const [refundExternalReference, setRefundExternalReference] = useState("");
  const [refundReason, setRefundReason] = useState("");
  const [refundBusy, setRefundBusy] = useState(false);
  const [refundMessage, setRefundMessage] = useState("");
  const refundStorageKey =
    result?.detail && session.user?.id
      ? adminOrderRefundStorageKey(session.user.id, result.detail.orderId)
      : null;
  const subscribeRefundStorage = useCallback(
    (listener: () => void) => subscribeToRefundStorage(refundStorageKey, listener),
    [refundStorageKey],
  );
  const getRefundStorageSnapshot = useCallback(
    () => readPendingAdminRefundRaw(refundStorageKey),
    [refundStorageKey],
  );
  const storedRefundRequest = useSyncExternalStore(
    subscribeRefundStorage,
    getRefundStorageSnapshot,
    () => refundRecoveryLoading,
  );
  const refundRecoveryReady = storedRefundRequest !== refundRecoveryLoading;
  const pendingRefund = parsePendingAdminRefund(storedRefundRequest);
  const availableRefundComponents = result?.detail?.refundComponents;
  const validSelectedRefundItems = selectedRefundItems.filter((variantId) =>
    availableRefundComponents?.items.some((item) => item.variantId === variantId),
  );
  const validSelectedRefundFees = selectedRefundFees.filter((id) =>
    availableRefundComponents?.fees.some((fee) => fee.id === id),
  );
  const invalidSelectedRefundQuantity =
    !pendingRefund &&
    validSelectedRefundItems.some((variantId) => {
      const item = availableRefundComponents?.items.find(
        (candidate) => candidate.variantId === variantId,
      );
      return (
        !item ||
        parseRefundItemQuantity(selectedRefundItemQuantities[variantId], item.quantity) === null
      );
    });
  const shippingAmount =
    selectedRefundShipping && availableRefundComponents?.shipping
      ? parseRefundItemQuantity(refundShippingAmount, availableRefundComponents.shipping.amount)
      : undefined;
  const feeAmounts = validSelectedRefundFees.map((id) => {
    const fee = availableRefundComponents?.fees.find((candidate) => candidate.id === id);
    return { id, amount: fee ? parseRefundItemQuantity(refundFeeAmounts[id], fee.amount) : null };
  });
  const invalidSelectedComponentAmount =
    !pendingRefund &&
    ((selectedRefundShipping && shippingAmount === null) ||
      feeAmounts.some(({ amount }) => amount === null));
  const selectedRefundComponents = {
    items: validSelectedRefundItems.flatMap((variantId) => {
      const item = availableRefundComponents?.items.find(
        (candidate) => candidate.variantId === variantId,
      );
      if (!item) {
        return [];
      }
      const quantity = parseRefundItemQuantity(
        selectedRefundItemQuantities[variantId],
        item.quantity,
      );
      return [{ variantId, quantity: quantity ?? 0 }];
    }),
    shipping: selectedRefundShipping && Boolean(availableRefundComponents?.shipping),
    fees: validSelectedRefundFees,
    ...(selectedRefundShipping && refundShippingAmount !== undefined && shippingAmount
      ? { shippingAmount }
      : null),
    ...(feeAmounts.length
      ? {
          feeAmounts: feeAmounts.flatMap(({ id, amount }) =>
            amount && refundFeeAmounts[id] !== undefined ? [{ id, amount }] : [],
          ),
        }
      : null),
  };
  const selectedRefundComponentTotal = availableRefundComponents
    ? availableRefundComponents.items
        .filter((item) => validSelectedRefundItems.includes(item.variantId))
        .reduce((total, item) => {
          const quantity = parseRefundItemQuantity(
            selectedRefundItemQuantities[item.variantId],
            item.quantity,
          );
          return quantity === null
            ? total
            : total + BigInt(refundItemAmountForQuantity(item, quantity));
        }, 0n) +
      (selectedRefundComponents.shipping ? BigInt(shippingAmount ?? 0) : 0n) +
      feeAmounts.reduce((total, fee) => total + BigInt(fee.amount ?? 0), 0n)
    : 0n;
  const selectedRefundComponentAmount =
    selectedRefundComponentTotal <= BigInt(Number.MAX_SAFE_INTEGER)
      ? Number(selectedRefundComponentTotal)
      : 0;
  const useRefundComponents = Boolean(availableRefundComponents?.required || refundComponentMode);
  const hasSelectableRefundComponents = Boolean(
    availableRefundComponents &&
    (availableRefundComponents.items.length > 0 ||
      availableRefundComponents.shipping ||
      availableRefundComponents.fees.length > 0),
  );
  const visibleRefundMessage =
    refundMessage ||
    (pendingRefund
      ? "A previous refund request has an uncertain result. Retry this same request to reconcile it."
      : "");
  const canRead = hasPermission(session, "content.read");
  const canCompleteOrders = hasPermission(session, "content.publish");
  const canRefundOrders =
    session.isAuthenticated &&
    Boolean(session.user?.id) &&
    canRead &&
    canCompleteOrders &&
    !session.agent &&
    !session.scope?.apiKeyId &&
    (!session.scope?.collections || session.scope.collections.includes("order"));
  const eligibleBulkOrders = (result?.page.items ?? []).filter(
    (item) =>
      !item.fulfillmentBlockedByDispute &&
      ["processing", "paid"].includes(item.status) &&
      ["paid", "no_payment_required"].includes(item.paymentStatus) &&
      item.fulfillmentStatus === "ready",
  );
  const selectedBulkOrders = bulkSelection.filter((id) =>
    eligibleBulkOrders.some((item) => item.orderId === id),
  );
  const handleBulkFulfillment = (): void => {
    if (!selectedBulkOrders.length || bulkBusy) {
      return;
    }
    setBulkBusy(true);
    setBulkMessage("");
    void (async () => {
      try {
        const response = await fetch("/api/cms/v1/ops/tancommerceBulkFulfillAdminOrders", {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json" },
          cache: "no-store",
          body: JSON.stringify({ orderIds: selectedBulkOrders }),
        });
        const body: unknown = await response.json();
        if (!response.ok) {
          throw new Error("Bulk fulfillment unavailable.");
        }
        const { result: outcome } = z
          .object({
            result: z.object({
              results: z.array(
                z.object({
                  orderId: z.string(),
                  status: z.enum([
                    "fulfilled",
                    "already_fulfilled",
                    "not_found",
                    "ineligible",
                    "unconfirmed",
                  ]),
                }),
              ),
            }),
          })
          .parse(body);
        setBulkMessage(
          outcome.results
            .map(
              ({ orderId, status }) =>
                `${eligibleBulkOrders.find((item) => item.orderId === orderId)?.orderNumber ?? orderId}: ${status.replaceAll("_", " ")}`,
            )
            .join(", "),
        );
        setBulkSelection(
          outcome.results
            .filter(({ status }) => status === "unconfirmed")
            .map(({ orderId }) => orderId),
        );
        await router.invalidate();
      } catch {
        setBulkMessage("The result could not be confirmed. Refresh or retry the selected orders.");
      } finally {
        setBulkBusy(false);
      }
    })();
  };
  const handleAddOrderNote = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (!result?.detail || !noteText.trim()) {
      return;
    }
    const text = noteText.trim();
    const prior = noteRequest.current;
    const requestId = prior?.text === text ? prior.id : crypto.randomUUID();
    noteRequest.current = { text, id: requestId };
    setNoteBusy(true);
    setNoteMessage("Adding internal note.");
    void addAdminOrderNote(result.detail.orderId, requestId, text)
      .then((outcome) => {
        setNoteText("");
        noteRequest.current = null;
        setNoteMessage(
          outcome.status === "added" ? "Internal note added." : "Internal note was already saved.",
        );
        return router.invalidate().catch(() => {
          setNoteMessage("Internal note saved. Refresh to verify the current order history.");
        });
      })
      .catch(() => {
        setNoteMessage("The internal note could not be saved. Verify the order and staff access.");
      })
      .finally(() => setNoteBusy(false));
  };
  const handleAddCustomerOrderNote = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (!result?.detail || !customerNoteText.trim()) {
      return;
    }
    const text = customerNoteText.trim();
    const prior = customerNoteRequest.current;
    const requestId = prior?.text === text ? prior.id : crypto.randomUUID();
    customerNoteRequest.current = { text, id: requestId };
    setCustomerNoteBusy(true);
    setCustomerNoteMessage("Saving customer note and queueing notification.");
    void addAdminCustomerOrderNote(result.detail.orderId, requestId, text)
      .then((outcome) => {
        setCustomerNoteText("");
        customerNoteRequest.current = null;
        setCustomerNoteMessage(
          outcome.status === "queued"
            ? "Customer note saved. Notification queued."
            : "Customer note was already saved. Notification may still be pending.",
        );
        return router.invalidate().catch(() => {
          setCustomerNoteMessage("Customer note saved. Notification queued. Refresh to verify it.");
        });
      })
      .catch(() => {
        setCustomerNoteMessage(
          "The customer note could not be saved. Verify the order, staff access, and mail setup.",
        );
      })
      .finally(() => setCustomerNoteBusy(false));
  };
  const handleCompleteOrder = (orderId: string): void => {
    setCompletionBusy(true);
    setCompletionMessage("Completing order.");
    void completeAdminOrder(orderId)
      .then((outcome) => {
        setCompletionMessage(
          outcome.status === "fulfilled"
            ? "Order marked fulfilled."
            : "Order was already fulfilled.",
        );
        return router.invalidate().catch(() => {
          setCompletionMessage("Order marked fulfilled. Refresh to verify its current state.");
        });
      })
      .catch(() => {
        setCompletionMessage(
          "The order could not be fulfilled. Verify payment, fulfillment, and staff access.",
        );
      })
      .finally(() => setCompletionBusy(false));
  };
  const handleOrderRefund = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const detail = result?.detail;
    if (!detail || !canRefundOrders) {
      return;
    }
    if (detail.refundMethod !== "manual_offline" && detail.refundMethod !== "stripe") {
      setRefundMessage("This payment must use its separate refund workflow.");
      return;
    }
    const priorRequest =
      pendingRefund && pendingRefund.method === detail.refundMethod ? pendingRefund : null;
    if (!priorRequest && useRefundComponents && invalidSelectedRefundQuantity) {
      setRefundMessage("Enter a whole quantity within the remaining item quantity.");
      return;
    }
    if (!priorRequest && useRefundComponents && invalidSelectedComponentAmount) {
      setRefundMessage("Enter a positive whole amount within each remaining component balance.");
      return;
    }
    if (
      !priorRequest &&
      useRefundComponents &&
      selectedRefundComponents.items.length === 0 &&
      !selectedRefundComponents.shipping &&
      selectedRefundComponents.fees.length === 0
    ) {
      setRefundMessage("Select at least one refundable order component.");
      return;
    }
    const components =
      priorRequest?.components ??
      (useRefundComponents ? refundComponentSelection.parse(selectedRefundComponents) : undefined);
    const amount =
      priorRequest?.amount ?? (components ? selectedRefundComponentAmount : Number(refundAmount));
    if (!priorRequest && (!Number.isSafeInteger(amount) || amount <= 0)) {
      setRefundMessage("Enter a positive whole amount in the order currency's minor units.");
      return;
    }
    const externalReference = priorRequest?.externalReference ?? refundExternalReference.trim();
    if (detail.refundMethod === "manual_offline" && !externalReference) {
      setRefundMessage("Enter the reference for the refund already completed outside the store.");
      return;
    }
    const request: PendingAdminRefund = priorRequest
      ? priorRequest
      : {
          method: detail.refundMethod,
          requestId: crypto.randomUUID(),
          amount,
          ...(components ? { components } : null),
          ...(restockRefundItems && components?.items.length ? { restock: true } : null),
          ...(refundReason.trim() ? { reason: refundReason.trim() } : null),
          ...(detail.refundMethod === "manual_offline" ? { externalReference } : null),
        };
    if (!refundStorageKey || !writePendingAdminRefund(refundStorageKey, request)) {
      setRefundMessage("This browser cannot save a safe retry key. No refund request was sent.");
      return;
    }
    setRefundBusy(true);
    setRefundMessage(
      request.method === "stripe"
        ? "Requesting a Stripe refund."
        : "Recording the external refund.",
    );
    try {
      const outcome = await submitAdminOrderRefund(
        request.method === "stripe"
          ? "tancommerceRequestStripeOrderRefund"
          : "tancommerceRecordManualOrderRefund",
        {
          orderId: detail.orderId,
          requestId: request.requestId,
          amount: request.amount,
          ...(request.components ? { components: request.components } : null),
          ...(request.restock ? { restock: true } : null),
          ...(request.reason ? { reason: request.reason } : null),
          ...(request.externalReference ? { externalReference: request.externalReference } : null),
        },
      );
      if (request.method === "stripe" && ["pending", "unknown"].includes(outcome.status)) {
        setRefundMessage(
          `Stripe reports ${outcome.status}. The amount remains reserved. Retry this same request to reconcile it.`,
        );
      } else if (request.method === "manual_offline") {
        if (refundStorageKey && outcome.restockStatus !== "failed") {
          clearPendingAdminRefund(refundStorageKey);
        }
        setRefundAmount("");
        setRefundComponentMode(false);
        setSelectedRefundItems([]);
        setSelectedRefundShipping(false);
        setSelectedRefundFees([]);
        setRefundShippingAmount(undefined);
        setRefundFeeAmounts({});
        setRefundExternalReference("");
        setRefundReason("");
        setRefundMessage(
          outcome.restockStatus === "failed"
            ? `External refund recorded: ${formatMoney({ amount: outcome.amount, currency: outcome.currency })}. Inventory restock failed; resolve the inventory issue and retry this same request.`
            : `External refund ${outcome.duplicate ? "was already recorded" : "recorded"}: ${formatMoney({ amount: outcome.amount, currency: outcome.currency })}. ${outcome.restockStatus === "completed" ? "The selected inventory restock step completed. " : ""}This records the staff observation; it does not move money.`,
        );
      } else if (outcome.status === "recorded") {
        if (refundStorageKey && outcome.restockStatus !== "failed") {
          clearPendingAdminRefund(refundStorageKey);
        }
        setRefundAmount("");
        setRefundComponentMode(false);
        setSelectedRefundItems([]);
        setSelectedRefundShipping(false);
        setSelectedRefundFees([]);
        setRefundShippingAmount(undefined);
        setRefundFeeAmounts({});
        setRefundReason("");
        setRefundMessage(
          outcome.restockStatus === "failed"
            ? `Stripe confirmed the refund: ${formatMoney({ amount: outcome.amount, currency: outcome.currency })}. Inventory restock failed; resolve the inventory issue and retry this same request.`
            : `Stripe confirmed the refund: ${formatMoney({ amount: outcome.amount, currency: outcome.currency })}. ${outcome.restockStatus === "completed" ? "The selected inventory restock step completed. " : ""}${formatMoney({ amount: outcome.remainingAmount, currency: outcome.currency })} remains available.`,
        );
      } else {
        if (refundStorageKey) {
          clearPendingAdminRefund(refundStorageKey);
        }
        setRefundAmount("");
        setRefundComponentMode(false);
        setSelectedRefundItems([]);
        setSelectedRefundShipping(false);
        setSelectedRefundFees([]);
        setRefundShippingAmount(undefined);
        setRefundFeeAmounts({});
        setRefundReason("");
        setRefundMessage("Stripe failed or canceled this refund. Its reservation was released.");
      }
      await router.invalidate().catch(() => {
        setRefundMessage((current) => `${current} Refresh the order to confirm its latest status.`);
      });
    } catch (error) {
      const ambiguous = !(error instanceof AdminOrderRefundError) || error.ambiguous;
      if (!ambiguous && refundStorageKey) {
        clearPendingAdminRefund(refundStorageKey);
      }
      setRefundMessage(
        ambiguous
          ? "The refund result is not confirmed. Retry this same request before entering another amount."
          : "The refund was rejected. Check order eligibility and your CMS staff access.",
      );
    } finally {
      setRefundBusy(false);
    }
  };
  const orderFilters: Record<string, string> = {};
  const selectedFilters = {
    status: search.status,
    paymentStatus: search.paymentStatus,
    salesChannel: search.salesChannel,
    q: search.q,
    placedFrom: search.placedFrom,
    placedThrough: search.placedThrough,
    currency: search.currency,
    minTotal: search.minTotal,
    maxTotal: search.maxTotal,
  };
  for (const [key, value] of Object.entries(selectedFilters)) {
    if (value) {
      orderFilters[key] = value;
    }
  }
  const orderNavigation = {
    ...orderFilters,
    ...(search.reportStartDate ? { reportStartDate: search.reportStartDate } : null),
    ...(search.reportEndDate ? { reportEndDate: search.reportEndDate } : null),
  };
  const orderLink = (item: z.infer<typeof orderSummary>) =>
    "?" + new URLSearchParams({ ...orderNavigation, orderId: item.orderId });
  const backToOrdersLink = () => "?" + new URLSearchParams(orderNavigation);

  const content = (
    <div className="cms-commerce-admin">
      <h1>Orders</h1>
      {canRead && result?.withdrawalEnabled && (
        <a href="/admin/order-withdrawals">Order withdrawals</a>
      )}
      {!canRead ? (
        <p role="status">Order administration requires an authorized CMS staff session.</p>
      ) : result === null ? (
        <p role="status">Order administration is unavailable for this account.</p>
      ) : (
        <>
          <form method="get" aria-label="Filter orders">
            {search.reportStartDate && (
              <input type="hidden" name="reportStartDate" value={search.reportStartDate} />
            )}
            {search.reportEndDate && (
              <input type="hidden" name="reportEndDate" value={search.reportEndDate} />
            )}
            <label>
              {session.role === "admin" || session.role === "editor"
                ? "Order number or customer email"
                : "Order number"}
              <input name="q" type="search" maxLength={100} defaultValue={search.q ?? ""} />
            </label>
            <label>
              Order status
              <select name="status" defaultValue={search.status ?? ""}>
                <option value="">All statuses</option>
                {orderStatuses.map((status) => (
                  <option key={status} value={status}>
                    {status}
                  </option>
                ))}
              </select>
            </label>
            {supportsOrderListFilters && (
              <>
                <label>
                  Payment status
                  <select name="paymentStatus" defaultValue={search.paymentStatus ?? ""}>
                    <option value="">All payment statuses</option>
                    {paymentStatuses.map((status) => (
                      <option key={status} value={status}>
                        {status.replaceAll("_", " ")}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Sales channel
                  <select name="salesChannel" defaultValue={search.salesChannel ?? ""}>
                    <option value="">All channels</option>
                    <option value="online">Online</option>
                    <option value="pos">Point of sale</option>
                  </select>
                </label>
                <label>
                  Placed from{" "}
                  <input type="date" name="placedFrom" defaultValue={search.placedFrom} />
                </label>
                <label>
                  Placed through{" "}
                  <input type="date" name="placedThrough" defaultValue={search.placedThrough} />
                </label>
                <label>
                  Order currency{" "}
                  <input
                    name="currency"
                    maxLength={3}
                    autoCapitalize="characters"
                    defaultValue={search.currency}
                  />
                </label>
                <label>
                  Minimum total{" "}
                  <input
                    name="minTotal"
                    inputMode="decimal"
                    maxLength={24}
                    defaultValue={search.minTotal}
                  />
                </label>
                <label>
                  Maximum total{" "}
                  <input
                    name="maxTotal"
                    inputMode="decimal"
                    maxLength={24}
                    defaultValue={search.maxTotal}
                  />
                </label>
                <p>
                  Placement dates use the store time zone. Choose a currency to filter by total.
                </p>
              </>
            )}
            <button type="submit">Filter orders</button>
          </form>
          {result.filterError && (
            <p role="alert">Check the order dates, currency, and total range.</p>
          )}
          <section aria-labelledby="order-status-report-title">
            <h2 id="order-status-report-title">Order status report</h2>
            <p>
              Counts use the store time zone and current order and payment statuses. Legacy orders
              without a trusted placement time are unavailable for date reports. Amounts include
              paid, partially refunded, and refunded orders by placement date. They are order
              totals, including any tax, shipping, or fees, and recorded refunds are shown against
              the original order date. Manually recorded refunds do not prove that funds moved.
            </p>
            <form method="get" aria-label="Order status report">
              {Object.entries(orderFilters).map(([name, value]) => (
                <input key={name} type="hidden" name={name} value={value} />
              ))}
              <label>
                Start date
                <input
                  name="reportStartDate"
                  type="date"
                  required
                  defaultValue={search.reportStartDate ?? ""}
                />
              </label>
              <label>
                End date
                <input
                  name="reportEndDate"
                  type="date"
                  required
                  defaultValue={search.reportEndDate ?? ""}
                />
              </label>
              <button type="submit">Run report</button>
            </form>
            {result.reportUnavailable ? (
              <p role="status">The order status report is unavailable for these dates.</p>
            ) : result.report ? (
              <div aria-label="Order status report results">
                <p>
                  {result.report.orderCount} orders from {result.report.startDate} through{" "}
                  {result.report.endDate} ({result.report.timeZone})
                </p>
                <ul aria-label="Orders by status">
                  {result.report.byStatus.map(({ status, count }) => (
                    <li key={status}>
                      {status}: {count}
                    </li>
                  ))}
                </ul>
                <ul aria-label="Orders by payment status">
                  {result.report.byPaymentStatus.map(({ paymentStatus, count }) => (
                    <li key={paymentStatus}>
                      {paymentStatus}: {count}
                    </li>
                  ))}
                </ul>
                <h3>Order totals by currency</h3>
                <ul aria-label="Order totals by currency">
                  {result.report.orderMoneyByCurrency.map((money) => (
                    <li key={money.currency}>
                      {money.currency}:{" "}
                      {formatMoney({ amount: money.orderTotalAmount, currency: money.currency })}
                      {" order total, "}
                      {formatMoney({
                        amount: money.recordedRefundAmount,
                        currency: money.currency,
                      })}
                      {" recorded refunds, "}
                      {formatMoney({
                        amount: money.stripeDisputeLostAmount,
                        currency: money.currency,
                      })}
                      {" lost Stripe disputes, "}
                      {formatMoney({
                        amount: money.netAfterRefundsAndDisputes,
                        currency: money.currency,
                      })}
                      {" after refunds and dispute losses"}
                    </li>
                  ))}
                </ul>
                <h3>Shipping charges (pre-tax)</h3>
                <ul aria-label="Shipping charges by currency">
                  {result.report.shippingSummary.byCurrency.map((money) => (
                    <li key={money.currency}>
                      {money.currency}:{" "}
                      {formatMoney({ amount: money.shippingAmount, currency: money.currency })}
                      {" shipping charges, "}
                      {formatMoney({
                        amount: money.recordedShippingRefundAmount,
                        currency: money.currency,
                      })}
                      {" recorded shipping refunds, "}
                      {formatMoney({ amount: money.netShippingAmount, currency: money.currency })}
                      {" net shipping charges"}
                    </li>
                  ))}
                </ul>
                {!result.report.shippingSummary.complete ? (
                  <p role="status">
                    Shipping totals are incomplete.{" "}
                    {result.report.shippingSummary.ordersMissingShippingSnapshot} orders lack a
                    saved shipping snapshot and{" "}
                    {result.report.shippingSummary.ordersMissingRefundAllocation} orders lack a
                    reliable shipping-refund allocation.
                  </p>
                ) : null}
              </div>
            ) : null}
          </section>
          {canRead && (result.page.items.length > 0 || search.exportJob) && (
            <AdminOrderSummaryExport
              exportJob={search.exportJob}
              orderIds={result.page.items.map(({ orderId }) => orderId)}
              filters={{
                status: search.status,
                paymentStatus: search.paymentStatus,
                salesChannel: search.salesChannel,
                placedFrom: search.placedFrom || undefined,
                placedThrough: search.placedThrough || undefined,
                currency: search.currency || undefined,
                minTotal: search.minTotal || undefined,
                maxTotal: search.maxTotal || undefined,
                search: search.q?.trim() || undefined,
              }}
            />
          )}
          {result.page.items.length ? (
            <>
              {canCompleteOrders && eligibleBulkOrders.length > 0 ? (
                <div>
                  <button
                    type="button"
                    disabled={bulkBusy || !selectedBulkOrders.length}
                    onClick={handleBulkFulfillment}
                  >
                    {bulkBusy ? "Fulfilling orders…" : "Fulfill selected orders"}
                  </button>
                  <p>Select up to 25 eligible orders on this page.</p>
                </div>
              ) : null}
              {canCompleteOrders && (
                <AdminBulkDownloadRegeneration
                  orders={result.page.items.filter(
                    (item) =>
                      ["processing", "paid", "fulfilled"].includes(item.status) &&
                      ["paid", "no_payment_required"].includes(item.paymentStatus),
                  )}
                />
              )}
              {canRefundOrders && (
                <AdminBulkOrderDetails
                  orders={result.page.items.filter(
                    (item) =>
                      ["processing", "paid", "fulfilled"].includes(item.status) &&
                      ["paid", "no_payment_required"].includes(item.paymentStatus),
                  )}
                />
              )}
              {bulkMessage && <p role="status">{bulkMessage}</p>}
              <AdminDataTable
                caption="Authorized store orders"
                rows={result.page.items}
                getRowId={(item) => item.orderId}
                columns={[
                  ...(canCompleteOrders
                    ? [
                        {
                          id: "select",
                          label: "Select",
                          render: (item: z.infer<typeof orderSummary>) =>
                            eligibleBulkOrders.some((order) => order.orderId === item.orderId) ? (
                              <input
                                type="checkbox"
                                aria-label={`Select order ${item.orderNumber}`}
                                checked={selectedBulkOrders.includes(item.orderId)}
                                disabled={
                                  bulkBusy ||
                                  (selectedBulkOrders.length >= 25 &&
                                    !selectedBulkOrders.includes(item.orderId))
                                }
                                onChange={(event) => {
                                  const checked = event.currentTarget.checked;
                                  setBulkSelection((current) =>
                                    checked
                                      ? [
                                          ...current.filter((id) => id !== item.orderId),
                                          item.orderId,
                                        ]
                                      : current.filter((id) => id !== item.orderId),
                                  );
                                }}
                              />
                            ) : null,
                        },
                      ]
                    : []),
                  {
                    id: "order",
                    label: "Order",
                    render: (item) => <a href={orderLink(item)}>{item.orderNumber}</a>,
                  },
                  { id: "status", label: "Status", render: (item) => item.status },
                  { id: "payment", label: "Payment", render: (item) => item.paymentStatus },
                  {
                    id: "fulfillment",
                    label: "Fulfillment",
                    render: (item) => item.fulfillmentStatus,
                  },
                  {
                    id: "total",
                    label: "Total",
                    render: (item) => formatMoney({ amount: item.amount, currency: item.currency }),
                  },
                  {
                    id: "refunded",
                    label: "Refunded",
                    render: (item) =>
                      formatMoney({ amount: item.refundedAmount, currency: item.currency }),
                  },
                  { id: "items", label: "Items", render: (item) => item.itemCount },
                ]}
              />
            </>
          ) : (
            <p>There are no orders in this page.</p>
          )}
          {result.page.nextCursor && (
            <a
              href={
                "?" +
                new URLSearchParams({
                  ...orderNavigation,
                  cursor: result.page.nextCursor,
                })
              }
            >
              Next page
            </a>
          )}
          {result.detailUnavailable && <p role="status">This order is unavailable.</p>}
          {result.detail && (
            <section aria-labelledby="order-detail-title">
              <h2 id="order-detail-title">Order {result.detail.orderNumber}</h2>
              {result.detail.pickup && (
                <section aria-label="Local pickup">
                  <h3>Local pickup</h3>
                  <p>{result.detail.pickup.location ?? "No pickup location was recorded."}</p>
                  {result.detail.pickup.hours && <p>{result.detail.pickup.hours}</p>}
                  {result.detail.pickup.instructions && (
                    <p className="whitespace-pre-wrap">{result.detail.pickup.instructions}</p>
                  )}
                </section>
              )}
              {result.detail.shippingDestination && (
                <section aria-label="Checkout shipping destination">
                  <h3>Checkout shipping destination</h3>
                  {result.detail.shippingStreet && (
                    <>
                      <p>{result.detail.shippingStreet.line1}</p>
                      {result.detail.shippingStreet.line2 && (
                        <p>{result.detail.shippingStreet.line2}</p>
                      )}
                    </>
                  )}
                  <p>
                    {[
                      result.detail.shippingDestination.city,
                      result.detail.shippingDestination.region,
                      result.detail.shippingDestination.postcode,
                      result.detail.shippingDestination.country,
                    ]
                      .filter(Boolean)
                      .join(", ")}
                  </p>
                </section>
              )}
              {result.detail.stripeDisputes === null && (
                <p role="status">Stripe dispute evidence is unavailable.</p>
              )}
              {result.detail.stripeDisputes && result.detail.stripeDisputes.length > 0 && (
                <section aria-label="Stripe disputes">
                  <h3>Stripe disputes</h3>
                  {result.detail.stripeDisputes.some(({ status }) =>
                    [
                      "needs_response",
                      "under_review",
                      "warning_needs_response",
                      "warning_under_review",
                    ].includes(status),
                  ) && (
                    <p role="alert">
                      Review the open dispute in Stripe before shipping this order.
                    </p>
                  )}
                  <table>
                    <thead>
                      <tr>
                        <th scope="col">Dispute</th>
                        <th scope="col">Status</th>
                        <th scope="col">Amount</th>
                        <th scope="col">Response deadline (UTC)</th>
                        <th scope="col">Reason</th>
                      </tr>
                    </thead>
                    <tbody>
                      {result.detail.stripeDisputes.map((dispute) => (
                        <tr key={dispute.disputeId}>
                          <th scope="row">{dispute.disputeId}</th>
                          <td>{dispute.status.replaceAll("_", " ")}</td>
                          <td>{formatMoney(dispute)}</td>
                          <td>
                            {dispute.evidenceDueAt ? (
                              <time dateTime={dispute.evidenceDueAt}>
                                {dispute.evidenceDueAt.replace("T", " ").slice(0, 16)}
                              </time>
                            ) : (
                              "—"
                            )}
                          </td>
                          <td>{dispute.reason?.replaceAll("_", " ") ?? "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </section>
              )}
              <OrderShipments
                key={result.detail.orderId}
                order={result.detail}
                canBook={
                  canRefundOrders &&
                  !result.detail.fulfillmentBlockedByDispute &&
                  result.detail.fulfillmentStatus === "ready" &&
                  (result.detail.paymentStatus === "paid" ||
                    result.detail.paymentStatus === "no_payment_required")
                }
                canRefresh={canRefundOrders}
              />
              {result.detail.customerEmail && <p>Customer {result.detail.customerEmail}</p>}
              {result.detail.customerNote && (
                <p className="whitespace-pre-wrap">Checkout note: {result.detail.customerNote}</p>
              )}
              <AdminOrderReference
                key={result.detail.orderId}
                orderId={result.detail.orderId}
                reference={result.detail.merchantReference}
                revision={result.detail.revision}
                canEdit={
                  canRefundOrders &&
                  hasPermission(session, "content.write") &&
                  (session.isAdmin || session.role === "editor")
                }
              />
              <p>
                {result.detail.status} · {result.detail.paymentStatus} ·{" "}
                {result.detail.fulfillmentStatus}
              </p>
              <p>
                Total{" "}
                {formatMoney({ amount: result.detail.amount, currency: result.detail.currency })}
              </p>
              <p>
                Cost of goods after recorded item refunds{" "}
                {typeof result.detail.costTotal !== "number"
                  ? "Not recorded or incomplete"
                  : formatMoney({
                      amount: result.detail.costTotal,
                      currency: result.detail.currency,
                    })}
              </p>
              {typeof result.detail.refundedCostTotal === "number" &&
                result.detail.refundedCostTotal > 0 && (
                  <p>
                    Refunded item cost{" "}
                    {formatMoney({
                      amount: result.detail.refundedCostTotal,
                      currency: result.detail.currency,
                    })}
                  </p>
                )}
              {result.detail.refundedAmount > 0 && (
                <p>
                  Confirmed refunds{" "}
                  {formatMoney({
                    amount: result.detail.refundedAmount,
                    currency: result.detail.currency,
                  })}
                </p>
              )}
              {result.detail.stripeDisputeBalance && (
                <p>
                  Lost disputes{" "}
                  {formatMoney({
                    amount: result.detail.stripeDisputeBalance.lostAmount,
                    currency: result.detail.currency,
                  })}
                  {" · "}Net collected{" "}
                  {formatMoney({
                    amount: result.detail.stripeDisputeBalance.netCollectedAmount,
                    currency: result.detail.currency,
                  })}
                </p>
              )}
              <ul aria-label={`Items in order ${result.detail.orderNumber}`}>
                {result.detail.items.map((item, index) => (
                  <li key={`${item.variantId}-${index}`}>
                    {item.variantId}: {item.quantity} ×{" "}
                    {formatMoney({ amount: item.unitAmount, currency: result.detail.currency })}
                    {item.backorderedQuantity
                      ? ` · ${item.backorderedQuantity} on backorder`
                      : null}
                    {typeof item.costAmount !== "number"
                      ? " · Cost not recorded"
                      : ` · Cost ${formatMoney({ amount: item.costAmount, currency: result.detail.currency })}`}
                    {item.refundedQuantity > 0 ? ` · ${item.refundedQuantity} refunded` : null}
                    {typeof item.refundedCostAmount === "number" && item.refundedCostAmount > 0
                      ? ` · Refunded cost ${formatMoney({ amount: item.refundedCostAmount, currency: result.detail.currency })}`
                      : null}
                    <AdminOrderLineDescriptions
                      descriptions={item.descriptions ?? []}
                      orderId={result.detail.orderId}
                      lineIndex={index}
                    />
                  </li>
                ))}
              </ul>
              {"downloadGrants" in result &&
                (result.downloadGrants ? (
                  <AdminDownloadAccess
                    orderId={result.detail.orderId}
                    grants={result.downloadGrants}
                    canEdit={canCompleteOrders}
                    canRegenerate={
                      canCompleteOrders &&
                      ["processing", "paid", "fulfilled"].includes(result.detail.status) &&
                      ["paid", "no_payment_required"].includes(result.detail.paymentStatus)
                    }
                  />
                ) : (
                  <p role="status">Download access details are unavailable.</p>
                ))}
              {canCompleteOrders &&
                result.detail.customerEmail &&
                ["processing", "paid", "fulfilled"].includes(result.detail.status) &&
                ["paid", "no_payment_required"].includes(result.detail.paymentStatus) && (
                  <AdminOrderDetailsEmail
                    key={result.detail.orderId}
                    orderId={result.detail.orderId}
                  />
                )}
              <section aria-labelledby="order-notes-title">
                <h3 id="order-notes-title">Internal notes</h3>
                <p>Visible to authorized staff only. These notes are not sent to the customer.</p>
                {result.notesUnavailable ? (
                  <p role="status">Order notes are unavailable for this order.</p>
                ) : result.notes?.items.length ? (
                  <ol aria-label="Internal order notes">
                    {result.notes.items.map((note) => (
                      <li key={note.noteId}>
                        <p>{note.note}</p>
                        <p>
                          <span>Staff {note.authorId}</span> ·{" "}
                          <time dateTime={note.createdAt}>{note.createdAt}</time>
                        </p>
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p>No internal notes have been added.</p>
                )}
                {result.notes?.nextCursor && (
                  <a
                    href={
                      "?" +
                      new URLSearchParams({
                        ...orderNavigation,
                        ...(search.orderId ? { orderId: search.orderId } : null),
                        notesCursor: result.notes.nextCursor,
                      })
                    }
                  >
                    Older notes
                  </a>
                )}
                <section aria-labelledby="customer-order-notes-title">
                  <h3 id="customer-order-notes-title">Customer-visible notes</h3>
                  <p>
                    These notes appear in the shopper&apos;s order history. Saving a note queues an
                    email notification. Delivery can be retried and is not confirmed by this screen.
                  </p>
                  {result.customerNotesUnavailable ? (
                    <p role="status">Customer notes are unavailable for this order.</p>
                  ) : result.customerNotes?.items.length ? (
                    <ol aria-label="Customer-visible order notes">
                      {result.customerNotes.items.map((note) => (
                        <li key={note.noteId}>
                          <p>{note.note}</p>
                          <p>
                            <span>Staff {note.authorId}</span> ·{" "}
                            <time dateTime={note.createdAt}>{note.createdAt}</time>
                          </p>
                        </li>
                      ))}
                    </ol>
                  ) : (
                    <p>No customer-visible notes have been added.</p>
                  )}
                  {result.customerNotes?.nextCursor && (
                    <a
                      href={
                        "?" +
                        new URLSearchParams({
                          ...orderNavigation,
                          ...(search.orderId ? { orderId: search.orderId } : null),
                          customerNotesCursor: result.customerNotes.nextCursor,
                        })
                      }
                    >
                      Older customer notes
                    </a>
                  )}
                  {canCompleteOrders && (
                    <form onSubmit={handleAddCustomerOrderNote}>
                      <label htmlFor="admin-customer-order-note">Add a customer-visible note</label>
                      <textarea
                        id="admin-customer-order-note"
                        name="customerNote"
                        maxLength={5000}
                        required
                        value={customerNoteText}
                        onChange={(event) => setCustomerNoteText(event.currentTarget.value)}
                      />
                      <button type="submit" disabled={customerNoteBusy || !customerNoteText.trim()}>
                        {customerNoteBusy ? "Saving customer note…" : "Add customer note"}
                      </button>
                      <p role="status" aria-live="polite">
                        {customerNoteMessage}
                      </p>
                    </form>
                  )}
                </section>
                {canCompleteOrders && (
                  <form onSubmit={handleAddOrderNote}>
                    <label htmlFor="admin-order-note">Add an internal note</label>
                    <textarea
                      id="admin-order-note"
                      name="note"
                      maxLength={5000}
                      required
                      value={noteText}
                      onChange={(event) => setNoteText(event.currentTarget.value)}
                    />
                    <button type="submit" disabled={noteBusy || !noteText.trim()}>
                      {noteBusy ? "Adding note…" : "Add internal note"}
                    </button>
                    <p role="status" aria-live="polite">
                      {noteMessage}
                    </p>
                  </form>
                )}
              </section>
              {Boolean(result.detail.refundHistory?.length) && (
                <section aria-labelledby="order-refund-history-title">
                  <h3 id="order-refund-history-title">Refund history</h3>
                  <ul>
                    {result.detail.refundHistory?.map((refund) => {
                      const date = new Date(refund.refundedAt ?? refund.requestedAt);
                      const timestamp = Number.isFinite(date.getTime()) ? date.toISOString() : null;
                      return (
                        <li key={refund.requestId}>
                          {formatMoney({ amount: refund.amount, currency: result.detail.currency })}
                          {" · "}
                          {refund.method === "stripe"
                            ? "Stripe refund"
                            : "Manually recorded refund"}
                          {timestamp && (
                            <>
                              {" · "}
                              {refund.refundedAt === undefined ? "Requested " : "Refunded "}
                              <time dateTime={timestamp}>{timestamp}</time>
                            </>
                          )}
                          {refund.reason && <p>{refund.reason}</p>}
                        </li>
                      );
                    })}
                  </ul>
                </section>
              )}
              {result.detail.refundMethod === "marketplace" && (
                <section aria-labelledby="order-refund-title">
                  <h3 id="order-refund-title">Refunds</h3>
                  <p>
                    This order has marketplace payment state. Use the separate marketplace refund
                    and seller-recovery workflow; this form never submits a single-store refund.
                  </p>
                </section>
              )}
              {(result.detail.refundMethod === "manual_offline" ||
                result.detail.refundMethod === "stripe") && (
                <section aria-labelledby="order-refund-title">
                  <h3 id="order-refund-title">Refund</h3>
                  <p>
                    Confirmed refunds:{" "}
                    {formatMoney({
                      amount: result.detail.refundedAmount,
                      currency: result.detail.currency,
                    })}
                  </p>
                  {!canRefundOrders ? (
                    <p role="status">
                      Refund actions require authorized staff with content publish permission.
                    </p>
                  ) : !refundRecoveryReady ? (
                    <p role="status">Checking for a refund request that needs reconciliation.</p>
                  ) : (result.detail.stripeDisputeBalance?.netCollectedAmount ??
                      result.detail.amount - result.detail.refundedAmount) <= 0 &&
                    !pendingRefund ? (
                    <p role="status">There is no remaining balance available for another refund.</p>
                  ) : (
                    <form onSubmit={(event) => void handleOrderRefund(event)}>
                      <p>
                        {result.detail.refundMethod === "stripe"
                          ? "Stripe verifies the saved payment and may return a pending or unknown result. Retry an uncertain request with the same values before starting another."
                          : "Use this only after the refund has been completed outside the store. This records the staff observation and does not move funds."}
                      </p>
                      {hasSelectableRefundComponents && (
                        <label htmlFor="admin-order-refund-components-mode">
                          <input
                            id="admin-order-refund-components-mode"
                            type="checkbox"
                            checked={useRefundComponents || Boolean(pendingRefund?.components)}
                            disabled={
                              refundBusy ||
                              pendingRefund?.method === result.detail.refundMethod ||
                              Boolean(availableRefundComponents?.required)
                            }
                            onChange={(event) =>
                              setRefundComponentMode(event.currentTarget.checked)
                            }
                          />
                          Refund selected order components with their saved tax breakdown
                        </label>
                      )}
                      {useRefundComponents && availableRefundComponents && (
                        <fieldset
                          disabled={
                            refundBusy || pendingRefund?.method === result.detail.refundMethod
                          }
                        >
                          <legend>Order components</legend>
                          {availableRefundComponents.required && (
                            <p>
                              This order already has an itemized refund. Continue selecting the
                              remaining components so refund accounting stays complete.
                            </p>
                          )}
                          {availableRefundComponents.items.map((item, index) => {
                            const selected = validSelectedRefundItems.includes(item.variantId);
                            const quantityId = `admin-order-refund-quantity-${index}`;
                            return (
                              <div key={item.variantId}>
                                <label>
                                  <input
                                    type="checkbox"
                                    checked={selected}
                                    onChange={(event) => {
                                      const checked = event.currentTarget.checked;
                                      setSelectedRefundItems((current) =>
                                        checked
                                          ? [...new Set([...current, item.variantId])]
                                          : current.filter((id) => id !== item.variantId),
                                      );
                                      if (checked) {
                                        setSelectedRefundItemQuantities((current) => ({
                                          ...current,
                                          [item.variantId]: String(item.quantity),
                                        }));
                                      } else {
                                        setSelectedRefundItemQuantities((current) => {
                                          const next = { ...current };
                                          delete next[item.variantId];
                                          return next;
                                        });
                                      }
                                    }}
                                  />
                                  Item {item.variantId}, {item.quantity} remaining unit(s),{" "}
                                  {formatMoney({
                                    amount: item.amount,
                                    currency: result.detail.currency,
                                  })}
                                  {item.taxAmount > 0
                                    ? ` including ${formatMoney({ amount: item.taxAmount, currency: result.detail.currency })} tax`
                                    : " including zero tax"}
                                </label>
                                {selected && (
                                  <label htmlFor={quantityId}>
                                    Quantity to refund for Item {item.variantId}
                                    <input
                                      id={quantityId}
                                      type="number"
                                      min={1}
                                      max={item.quantity}
                                      step={1}
                                      value={
                                        selectedRefundItemQuantities[item.variantId] ??
                                        String(item.quantity)
                                      }
                                      onChange={(event) => {
                                        const rawQuantity = event.currentTarget.value;
                                        setSelectedRefundItemQuantities((current) => ({
                                          ...current,
                                          [item.variantId]: rawQuantity,
                                        }));
                                      }}
                                    />
                                  </label>
                                )}
                              </div>
                            );
                          })}
                          {availableRefundComponents.shipping && (
                            <label>
                              <input
                                type="checkbox"
                                checked={selectedRefundComponents.shipping}
                                onChange={(event) => {
                                  setSelectedRefundShipping(event.currentTarget.checked);
                                  setRefundShippingAmount(undefined);
                                }}
                              />
                              Shipping,{" "}
                              {formatMoney({
                                amount: availableRefundComponents.shipping.amount,
                                currency: result.detail.currency,
                              })}
                              {availableRefundComponents.shipping.taxAmount > 0
                                ? ` including ${formatMoney({ amount: availableRefundComponents.shipping.taxAmount, currency: result.detail.currency })} tax`
                                : " including zero tax"}
                            </label>
                          )}
                          {selectedRefundComponents.shipping &&
                            availableRefundComponents.shipping && (
                              <label>
                                Shipping refund in minor units
                                <input
                                  type="number"
                                  min={1}
                                  max={availableRefundComponents.shipping.amount}
                                  step={1}
                                  value={
                                    refundShippingAmount ??
                                    String(availableRefundComponents.shipping.amount)
                                  }
                                  onChange={(event) =>
                                    setRefundShippingAmount(event.currentTarget.value)
                                  }
                                />
                              </label>
                            )}
                          {availableRefundComponents.fees.map((fee) => (
                            <div key={fee.id}>
                              <label>
                                <input
                                  type="checkbox"
                                  checked={validSelectedRefundFees.includes(fee.id)}
                                  onChange={(event) => {
                                    const checked = event.currentTarget.checked;
                                    setSelectedRefundFees((current) =>
                                      checked
                                        ? [...new Set([...current, fee.id])]
                                        : current.filter((id) => id !== fee.id),
                                    );
                                  }}
                                />
                                {fee.name},{" "}
                                {formatMoney({
                                  amount: fee.amount,
                                  currency: result.detail.currency,
                                })}
                                {fee.taxAmount > 0
                                  ? ` including ${formatMoney({ amount: fee.taxAmount, currency: result.detail.currency })} tax`
                                  : " including zero tax"}
                              </label>
                              {validSelectedRefundFees.includes(fee.id) && (
                                <label>
                                  {fee.name} refund in minor units
                                  <input
                                    type="number"
                                    min={1}
                                    max={fee.amount}
                                    step={1}
                                    value={refundFeeAmounts[fee.id] ?? String(fee.amount)}
                                    onChange={(event) => {
                                      const value = event.currentTarget.value;
                                      setRefundFeeAmounts((current) => ({
                                        ...current,
                                        [fee.id]: value,
                                      }));
                                    }}
                                  />
                                </label>
                              )}
                            </div>
                          ))}
                          <p>
                            Selecting an item defaults to its remaining quantity. Change the
                            quantity to refund fewer units. Shipping and fee amounts can be reduced.
                            Taxes are allocated from the saved checkout.
                          </p>
                        </fieldset>
                      )}
                      {useRefundComponents && invalidSelectedComponentAmount && (
                        <p role="alert">
                          Enter a positive whole amount within each remaining component balance.
                        </p>
                      )}
                      {useRefundComponents && invalidSelectedRefundQuantity && (
                        <p role="alert">
                          Enter a whole quantity within the remaining item quantity.
                        </p>
                      )}
                      {(validSelectedRefundItems.length > 0 || pendingRefund?.restock) && (
                        <label htmlFor="admin-order-refund-restock">
                          <input
                            id="admin-order-refund-restock"
                            type="checkbox"
                            checked={
                              pendingRefund ? pendingRefund.restock === true : restockRefundItems
                            }
                            disabled={
                              refundBusy || pendingRefund?.method === result.detail.refundMethod
                            }
                            onChange={(event) => setRestockRefundItems(event.currentTarget.checked)}
                          />
                          Restore inventory for selected items whose stock was reduced at checkout
                        </label>
                      )}
                      {pendingRefund?.components && (
                        <p role="status">
                          The saved component selection and amount will be reused for this retry.
                        </p>
                      )}
                      <label htmlFor="admin-order-refund-amount">
                        Refund amount in minor units ({result.detail.currency})
                      </label>
                      <input
                        id="admin-order-refund-amount"
                        name="amount"
                        type="number"
                        min={1}
                        step={1}
                        inputMode="numeric"
                        required
                        value={
                          pendingRefund?.amount ??
                          (useRefundComponents ? selectedRefundComponentAmount : refundAmount)
                        }
                        readOnly={useRefundComponents && !pendingRefund}
                        disabled={
                          refundBusy || pendingRefund?.method === result.detail.refundMethod
                        }
                        onChange={(event) => setRefundAmount(event.currentTarget.value)}
                      />
                      {result.detail.refundMethod === "manual_offline" && (
                        <>
                          <label htmlFor="admin-order-refund-reference">
                            External refund reference
                          </label>
                          <input
                            id="admin-order-refund-reference"
                            name="externalReference"
                            maxLength={256}
                            required
                            value={
                              pendingRefund?.method === "manual_offline"
                                ? (pendingRefund.externalReference ?? "")
                                : refundExternalReference
                            }
                            disabled={refundBusy || pendingRefund?.method === "manual_offline"}
                            onChange={(event) =>
                              setRefundExternalReference(event.currentTarget.value)
                            }
                          />
                        </>
                      )}
                      <label htmlFor="admin-order-refund-reason">Reason (optional)</label>
                      <textarea
                        id="admin-order-refund-reason"
                        name="reason"
                        maxLength={500}
                        rows={3}
                        value={
                          pendingRefund?.method === result.detail.refundMethod
                            ? (pendingRefund.reason ?? "")
                            : refundReason
                        }
                        disabled={
                          refundBusy || pendingRefund?.method === result.detail.refundMethod
                        }
                        onChange={(event) => setRefundReason(event.currentTarget.value)}
                      />
                      <button
                        type="submit"
                        disabled={
                          refundBusy ||
                          !refundRecoveryReady ||
                          (useRefundComponents &&
                            (invalidSelectedRefundQuantity || invalidSelectedComponentAmount)) ||
                          (useRefundComponents &&
                            !pendingRefund &&
                            selectedRefundComponentAmount <= 0)
                        }
                      >
                        {refundBusy
                          ? "Processing refund…"
                          : pendingRefund?.method === "stripe"
                            ? "Reconcile same Stripe request"
                            : pendingRefund?.method === "manual_offline"
                              ? "Retry same refund record"
                              : result.detail.refundMethod === "stripe"
                                ? "Request Stripe refund"
                                : "Record completed offline refund"}
                      </button>
                      <p role="status" aria-live="polite">
                        {visibleRefundMessage}
                      </p>
                    </form>
                  )}
                </section>
              )}
              {result.detail.fulfillmentBlockedByDispute && (
                <p role="status">
                  A Stripe dispute loss leaves no collected balance for fulfillment.
                </p>
              )}
              <AdminOrderFulfillment
                key={result.detail.orderId}
                orderId={result.detail.orderId}
                userId={session.user?.id}
                items={result.detail.items}
                records={result.detail.fulfillments}
                canRecord={
                  canCompleteOrders &&
                  !result.detail.fulfillmentBlockedByDispute &&
                  (result.detail.status === "processing" || result.detail.status === "paid") &&
                  (result.detail.paymentStatus === "paid" ||
                    result.detail.paymentStatus === "no_payment_required") &&
                  result.detail.fulfillmentStatus === "ready"
                }
                canVoid={
                  canCompleteOrders &&
                  result.detail.refundMethod !== "marketplace" &&
                  ["processing", "paid", "fulfilled"].includes(result.detail.status) &&
                  ["paid", "no_payment_required"].includes(result.detail.paymentStatus) &&
                  result.detail.fulfillmentStatus === "ready"
                }
                onRecorded={async () => {
                  await router.invalidate();
                }}
              />
              {canCompleteOrders &&
              !result.detail.fulfillmentBlockedByDispute &&
              !result.detail.fulfillments?.length &&
              (result.detail.status === "processing" || result.detail.status === "paid") &&
              (result.detail.paymentStatus === "paid" ||
                result.detail.paymentStatus === "no_payment_required") &&
              result.detail.fulfillmentStatus === "ready" ? (
                <button
                  type="button"
                  disabled={completionBusy}
                  onClick={() => {
                    if (result.detail) {
                      handleCompleteOrder(result.detail.orderId);
                    }
                  }}
                >
                  {completionBusy ? "Completing order…" : "Mark order fulfilled"}
                </button>
              ) : null}
              <p role="status" aria-live="polite">
                {completionMessage}
              </p>
            </section>
          )}
          {search.orderId && (
            <p>
              <a href={backToOrdersLink()}>Back to orders</a>
            </p>
          )}
        </>
      )}
    </div>
  );
  return canRead ? <AdminShell>{content}</AdminShell> : <main>{content}</main>;
}
