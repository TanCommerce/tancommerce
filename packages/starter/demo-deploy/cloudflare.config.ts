import { bindings, defineConfig, defineContainer, exports } from "cf/config";
// Cloudflare's configuration API requires the worker module namespace.
// eslint-disable-next-line import/no-namespace
import * as entrypoint from "./src/worker.ts" with { type: "cf-worker" };
const container = defineContainer({
  name: "tancommerce-demo-container",
  schedulingPolicy: "durable-object",
  images: { base: { dockerfile: "./Dockerfile" } },
});
export default defineConfig({
  worker: {
    name: "tancommerce-demo",
    entrypoint,
    compatibilityDate: "2026-12-11",
    env: {
      APP: bindings.durableObject({ worker: "tancommerce-demo", exportName: "DemoContainer" }),
      DATABASE_URL: bindings.secret(),
      DATABASE_URL_UNPOOLED: bindings.secret(),
      TANCOMMERCE_SITE_ORIGIN: bindings.secret(),
      TANCOMMERCE_SHOPPER_SECRET: bindings.secret(),
      TANCOMMERCE_RECOVERY_KEY: bindings.secret(),
      STRIPE_SECRET_KEY: bindings.secret(),
      STRIPE_WEBHOOK_SECRET: bindings.secret(),
    },
    exports: { DemoContainer: exports.durableObject({ storage: "sqlite", container }) },
  },
  containers: [container],
});
