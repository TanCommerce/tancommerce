import { fileURLToPath } from "node:url";
import { defineConfig } from "vite-plus";
import { tanstackCms } from "@tanstack/cms-ui-react/vite";
import { createRoutes } from "@tanstack/cms-ui-react/virtual-routes";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { nitro } from "nitro/vite";
import { checkoutRoutes } from "./src/checkout-routes.ts";
import { definition } from "./src/cms.definition.ts";

export default defineConfig(({ mode }) =>
  mode === "test"
    ? {
        test: {
          include: ["tests/**/*.test.ts"],
          server: { deps: { inline: ["@tanstack/cms-ui-react"] } },
        },
      }
    : {
        resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
        plugins: [
          tanstackCms(),
          tailwindcss(),
          tanstackStart({
            router: {
              virtualRouteConfig: createRoutes(definition, {
                public: {
                  index: "./index.tsx",
                  page: false,
                  post: false,
                  preview: false,
                  sitemap: false,
                },
                custom: checkoutRoutes,
                api: ["apiV1", "apiMedia", "apiMediaFile"],
              }),
            },
          }),
          nitro({ plugins: [fileURLToPath(new URL("./src/nitro-close.ts", import.meta.url))] }),
          react(),
        ],
        // Load the installed plugin in the app's SSR graph so CMS reads and writes share PGlite.
        ssr: { noExternal: ["tancommerce"] },
        optimizeDeps: {
          noDiscovery: true,
          include: [
            "react",
            "react-dom",
            "react-dom/client",
            "react/jsx-runtime",
            "react/jsx-dev-runtime",
          ],
        },
      },
);
