import { route } from "@tanstack/virtual-file-routes";

export const checkoutRoutes = [
  route("/products/$productId", "./products.$productId.tsx"),
  route("/stock-notifications", "./stock-notifications.tsx"),
  route("/checkout", "./checkout.tsx"),
  route("/checkout/cart", "./checkout.cart.ts"),
  route("/checkout/result", "./checkout.result.tsx"),
  route("/checkout/recovery", "./checkout.recovery.tsx"),
  route("/checkout/recovery/request", "./checkout.recovery.request.ts"),
  route("/checkout/recovery/redeem", "./checkout.recovery.redeem.ts"),
  route("/checkout/recovery/order", "./checkout.recovery.order.tsx"),
  route("/withdraw-order", "./withdraw-order.tsx"),
  route("/review-order", "./review-order.tsx"),
  route("/account/addresses", "./account.addresses.tsx"),
  route("/account/orders", "./account.orders.tsx"),
  route("/api/private-download-files", "./api.private-download-files.ts"),
  route("/api/downloads/$grantId", "./api.downloads.$grantId.ts"),
  route("/seller/orders", "./seller.orders.tsx"),
  route("/api/stripe/webhook", "./api.stripe.webhook.ts"),
  route("/api/paystack/webhook", "./api.paystack.webhook.ts"),
  route("/api/flutterwave/webhook", "./api.flutterwave.webhook.ts"),
  route("/internal/demo/reset", "./internal.demo.reset.ts"),
];
