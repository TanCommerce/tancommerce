import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import type { PointOfSaleOptions } from "./types.ts";
import { z } from "zod";
import { checkoutDestinationSchema } from "./checkout-destination.ts";
import { requirePosReceiptPolicy } from "./pos-store-settings.ts";
import { requirePosCatalogStaff } from "./pos-catalog.ts";
import {
  getPosOrderReceipt,
  listPosOrderHistory,
  sendPosOrderReceipt,
} from "./pos-order-history.ts";

const locationId = z.string().trim().min(1).max(200);
const resolveLocationSchema = checkoutDestinationSchema;

async function authorizeLocation(
  context: CmsOpContext,
  requestedLocation: string,
  config: PointOfSaleOptions,
  action: "order_history" | "receipt_print" | "receipt_email",
) {
  await requirePosCatalogStaff(context, config, action, requestedLocation);
  const { request, session } = context;
  if (!request) {
    throw new CmsError("POS staff access is required.", "FORBIDDEN");
  }
  let allowed: boolean;
  try {
    allowed = resolveLocationSchema.safeParse(
      await config.resolveLocation({ request, session, locationId: requestedLocation }),
    ).success;
  } catch {
    allowed = false;
  }
  if (!allowed) {
    throw new CmsError("POS location is unavailable for this staff member.", "FORBIDDEN");
  }
}

export function posHistoryOps(storeId: string, config: PointOfSaleOptions) {
  return [
    defineOp({
      name: "tancommerceListPosOrders",
      method: "GET",
      access: "public",
      description: "List verified cash sales at a staff-authorized POS location.",
      input: z.strictObject({
        locationId,
        limit: z.coerce.number().int().min(1).max(50).default(25),
        cursor: z
          .string()
          .regex(/^(0|[1-9]\d{0,8})$/)
          .optional(),
      }),
      async run(input, context) {
        await authorizeLocation(context, input.locationId, config, "order_history");
        return listPosOrderHistory(storeId, input.locationId, input.limit, input.cursor);
      },
    }),
    defineOp({
      name: "tancommerceGetPosOrderReceipt",
      method: "GET",
      access: "public",
      description: "Read a verified cash receipt for a staff-authorized POS location.",
      input: z.strictObject({ locationId, orderId: z.string().min(1).max(256) }),
      async run(input, context) {
        await authorizeLocation(context, input.locationId, config, "receipt_print");
        const store = await requirePosReceiptPolicy("print");
        return { ...(await getPosOrderReceipt(storeId, input.locationId, input.orderId)), store };
      },
    }),
    defineOp({
      name: "tancommerceSendPosOrderReceipt",
      method: "POST",
      access: "public",
      description: "Send the saved POS receipt to the email captured with the sale.",
      input: z.strictObject({ locationId, orderId: z.string().min(1).max(256) }),
      async run(input, context) {
        await authorizeLocation(context, input.locationId, config, "receipt_email");
        return sendPosOrderReceipt(storeId, input.locationId, input.orderId);
      },
    }),
  ] as const;
}
