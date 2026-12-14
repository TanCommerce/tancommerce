import { route } from "@tanstack/virtual-file-routes";

export const checkoutRoutes = [
  route("/products/$productId", "./products.$productId.tsx"),
  route("/checkout", "./checkout.tsx"),
  route("/checkout/cart", "./checkout.cart.ts"),
  route("/checkout/result", "./checkout.result.tsx"),
  route("/checkout/recovery", "./checkout.recovery.tsx"),
  route("/checkout/recovery/request", "./checkout.recovery.request.ts"),
  route("/checkout/recovery/redeem", "./checkout.recovery.redeem.ts"),
  route("/checkout/recovery/order", "./checkout.recovery.order.tsx"),
  route("/seller/orders", "./seller.orders.tsx"),
  route("/admin/marketplace-recovery", "./admin.marketplace-recovery.tsx"),
  route("/api/stripe/webhook", "./api.stripe.webhook.ts"),
  route("/api/paystack/webhook", "./api.paystack.webhook.ts"),
  route("/api/flutterwave/webhook", "./api.flutterwave.webhook.ts"),
  route("/internal/demo/reset", "./internal.demo.reset.ts"),
];
