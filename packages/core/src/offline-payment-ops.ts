import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import { z } from "zod";
import {
  offlineSettingsInputSchema,
  createOfflineOrder,
  listOfflinePaymentMethods,
  readShopperOfflineOrder,
  readStaffOfflineOrder,
  recordOfflinePayment,
  requestOfflineRefundOutcome,
  readOfflinePaymentSettings,
  saveOfflinePaymentSettings,
} from "./offline-payment.ts";
import { cancelUnpaidOfflineOrder } from "./offline-order-cancellation.ts";
import {
  bulkOfflineCancellationInput,
  runBulkOfflineCancellation,
} from "./bulk-offline-order-cancellation.ts";
import type {
  OfflinePaymentStaffAction,
  OfflinePaymentsConfig,
  TanCommerceOptions,
} from "./types.ts";
import type { ResolveCartOwner } from "./types.ts";

function staffActor(context: CmsOpContext) {
  const { request, session } = context;
  if (
    !request ||
    !["api", "human"].includes(context.actor) ||
    session.agent ||
    !session.isAuthenticated ||
    !session.user ||
    !session.role ||
    session.scope?.apiKeyId ||
    session.scope?.collections
  ) {
    throw new CmsError("Offline payment staff access is required.", "FORBIDDEN");
  }
  return { request, session };
}

async function authorize(
  config: OfflinePaymentsConfig,
  context: CmsOpContext,
  action: OfflinePaymentStaffAction,
  storeKey: string,
  orderId?: string,
) {
  const staff = staffActor(context);
  let allowed: boolean;
  try {
    allowed = await config.authorize({
      ...staff,
      action,
      storeKey,
      ...(orderId ? { orderId } : null),
    });
  } catch {
    throw new CmsError("Offline payment authorization is unavailable.", "INTERNAL");
  }
  if (!allowed) {
    throw new CmsError("Offline payment staff access is required.", "FORBIDDEN");
  }
  return staff;
}

async function shopperOwner(context: CmsOpContext, resolveOwner: ResolveCartOwner) {
  const { request, session } = context;
  if (
    !request ||
    !["api", "human"].includes(context.actor) ||
    session.agent ||
    session.scope?.apiKeyId
  ) {
    throw new CmsError("A shopper session is required.", "UNAUTHORIZED");
  }
  const owner = await resolveOwner(request);
  if (!owner?.trim()) {
    throw new CmsError("A shopper session is required.", "UNAUTHORIZED");
  }
  return { owner, request };
}

export function offlinePaymentOps(
  storeKey: string,
  resolveOwner: ResolveCartOwner,
  config: OfflinePaymentsConfig,
  resolveShopperKind?: TanCommerceOptions["resolveShopperKind"],
) {
  return [
    defineOp({
      name: "tancommerceListOfflinePaymentMethods",
      method: "GET",
      access: "public",
      description:
        "List currently eligible offline payment methods for the current shopper's checkout.",
      input: z.strictObject({ checkoutId: z.string().regex(/^checkout-[a-f0-9]{64}$/) }),
      async run({ checkoutId }, context) {
        const shopper = await shopperOwner(context, resolveOwner);
        return listOfflinePaymentMethods(storeKey, shopper.owner, checkoutId);
      },
    }),
    defineOp({
      name: "tancommerceCreateOfflineOrder",
      method: "POST",
      access: "public",
      description:
        "Create an unpaid order from the current shopper's eligible, confirmed server quote.",
      input: z.strictObject({
        checkoutId: z.string().regex(/^checkout-[a-f0-9]{64}$/),
        method: z.enum(["bank_transfer", "cheque", "cod"]),
      }),
      async run({ checkoutId, method }, context) {
        const shopper = await shopperOwner(context, resolveOwner);
        const { assertGuestCheckoutAllowed } = await import("./guest-checkout-settings.ts");
        await assertGuestCheckoutAllowed(
          resolveShopperKind ? await resolveShopperKind(shopper.request) : undefined,
        );
        return createOfflineOrder(storeKey, shopper.owner, checkoutId, method);
      },
    }),
    defineOp({
      name: "tancommerceGetOfflinePaymentOrder",
      method: "GET",
      access: "public",
      description: "Read the current shopper's private offline order and immutable instructions.",
      input: z.strictObject({ orderId: z.string().regex(/^checkout-[a-f0-9]{64}$/) }),
      async run({ orderId }, context) {
        const shopper = await shopperOwner(context, resolveOwner);
        return readShopperOfflineOrder(storeKey, shopper.owner, orderId);
      },
    }),
    defineOp({
      name: "tancommerceGetOfflinePaymentOrderForStaff",
      method: "GET",
      access: "public",
      description: "Read one known offline order after host staff authorization.",
      input: z.strictObject({ orderId: z.string().regex(/^checkout-[a-f0-9]{64}$/) }),
      async run({ orderId }, context) {
        await authorize(config, context, "read_order", storeKey, orderId);
        return readStaffOfflineOrder(storeKey, orderId);
      },
    }),
    defineOp({
      name: "tancommerceRecordOfflineReceipt",
      method: "POST",
      access: "public",
      description: "Record exact full bank-transfer or cheque funds cleared outside the store.",
      input: z.strictObject({
        orderId: z.string().regex(/^checkout-[a-f0-9]{64}$/),
        requestId: z.uuid(),
        amount: z.int().positive().safe(),
        currency: z.string().length(3),
      }),
      async run({ orderId, requestId, amount, currency }, context) {
        const staff = await authorize(config, context, "record_receipt", storeKey, orderId);
        return recordOfflinePayment(
          storeKey,
          orderId,
          requestId,
          amount,
          currency,
          "cleared",
          String(staff.session.user?.id ?? ""),
        );
      },
    }),
    defineOp({
      name: "tancommerceRecordCodCollection",
      method: "POST",
      access: "public",
      description: "Record exact full cash collection for a cash-on-delivery order.",
      input: z.strictObject({
        orderId: z.string().regex(/^checkout-[a-f0-9]{64}$/),
        requestId: z.uuid(),
        amount: z.int().positive().safe(),
        currency: z.string().length(3),
      }),
      async run({ orderId, requestId, amount, currency }, context) {
        const staff = await authorize(config, context, "record_collection", storeKey, orderId);
        return recordOfflinePayment(
          storeKey,
          orderId,
          requestId,
          amount,
          currency,
          "collected",
          String(staff.session.user?.id ?? ""),
        );
      },
    }),
    defineOp({
      name: "tancommerceBulkCancelUnpaidOfflineOrders",
      method: "POST",
      access: "public",
      description:
        "Cancel up to 25 individually authorized unpaid offline orders after confirmation.",
      input: bulkOfflineCancellationInput,
      async run(input, context) {
        staffActor(context);
        return runBulkOfflineCancellation(
          bulkOfflineCancellationInput.parse(input),
          async (orderId) => {
            const staff = await authorize(config, context, "cancel_order", storeKey, orderId);
            return cancelUnpaidOfflineOrder(
              storeKey,
              orderId,
              String(staff.session.user?.id ?? ""),
            );
          },
        );
      },
    }),
    defineOp({
      name: "tancommerceCancelUnpaidOfflineOrder",
      method: "POST",
      access: "public",
      description:
        "Cancel an unfulfilled offline order after staff confirm no funds were received.",
      input: z.strictObject({
        orderId: z.string().regex(/^checkout-[a-f0-9]{64}$/),
        confirmNoFundsReceived: z.literal(true),
      }),
      async run({ orderId }, context) {
        const staff = await authorize(config, context, "cancel_order", storeKey, orderId);
        return cancelUnpaidOfflineOrder(storeKey, orderId, String(staff.session.user?.id ?? ""));
      },
    }),
    defineOp({
      name: "tancommerceRequestOfflineRefund",
      method: "POST",
      access: "public",
      description: "Report that an offline refund needs manual reconciliation.",
      input: z.strictObject({ orderId: z.string().regex(/^checkout-[a-f0-9]{64}$/) }),
      async run({ orderId }, context) {
        await authorize(config, context, "request_refund", storeKey, orderId);
        return requestOfflineRefundOutcome(storeKey, orderId);
      },
    }),
    defineOp({
      name: "tancommerceGetOfflinePaymentSettings",
      method: "GET",
      access: "public",
      description: "Read one offline payment method configuration as authorized store staff.",
      input: z.strictObject({ method: z.enum(["bank_transfer", "cheque", "cod"]) }),
      async run({ method }, context) {
        await authorize(config, context, "read_settings", storeKey);
        return readOfflinePaymentSettings(storeKey, method);
      },
    }),
    defineOp({
      name: "tancommerceSaveOfflinePaymentSettings",
      method: "POST",
      access: "public",
      description: "Save one offline payment method configuration as authorized store staff.",
      input: offlineSettingsInputSchema,
      async run(input, context) {
        await authorize(config, context, "write_settings", storeKey);
        return saveOfflinePaymentSettings(storeKey, input);
      },
    }),
  ] as const;
}
