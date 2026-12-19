import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import { z } from "zod";
import {
  actOnProductStockNotification,
  productStockNotificationsAvailable,
  requestProductStockNotification,
} from "./stock-notification.ts";
import type { ProductStockNotificationOptions } from "./types.ts";

const subscribeInput = z.strictObject({
  variantId: z.string().trim().min(1).max(200),
  email: z.email().max(254),
});
const actionInput = z.strictObject({
  token: z.string().min(40).max(100),
  action: z.enum(["confirm", "unsubscribe"]),
});

function requireShopperLink(context: CmsOpContext) {
  if (
    !context.request ||
    !["api", "human"].includes(context.actor) ||
    context.session.agent ||
    context.session.scope?.apiKeyId
  ) {
    throw new CmsError("A shopper request is required.", "UNAUTHORIZED");
  }
}

export function productStockNotificationOps(
  storeId: string,
  options: ProductStockNotificationOptions,
) {
  return [
    defineOp({
      name: "tancommerceRequestStockNotification",
      method: "POST",
      access: "public",
      description: "Request a double-opt-in email when an unavailable product becomes available.",
      input: subscribeInput,
      async run(input, context) {
        requireShopperLink(context);
        if (!(await productStockNotificationsAvailable(options, storeId))) {
          throw new CmsError(
            "Stock notifications require a secure host URL, admission control, configured mail, and durable CMS events.",
            "NOT_CONFIGURED",
          );
        }
        return requestProductStockNotification(
          storeId,
          input.variantId,
          input.email,
          context.request!,
          options,
        );
      },
    }),
    defineOp({
      name: "tancommerceActOnStockNotification",
      method: "POST",
      access: "public",
      description: "Confirm or unsubscribe from a stock notification using its private email link.",
      input: actionInput,
      async run(input, context) {
        requireShopperLink(context);
        return actOnProductStockNotification(storeId, input.token, input.action);
      },
    }),
  ] as const;
}
