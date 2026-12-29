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

const routesDirectory = fileURLToPath(new URL("./src/routes", import.meta.url));

export default defineConfig(({ mode }) =>
  mode === "test"
    ? {
        test: {
          include: ["tests/**/*.test.ts", "tests/**/*.test.tsx"],
          server: { deps: { inline: ["@tanstack/cms-ui-react"] } },
        },
      }
    : {
        resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
        plugins: [
          tanstackCms({ routesDirectory }),
          tailwindcss(),
          tanstackStart({
            router: {
              virtualRouteConfig: createRoutes(definition, {
                renderers: "../cms.renderers.tsx",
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
        ssr: {
          noExternal: [
            "tancommerce",
            "@tancommerce/product-add-ons",
            "@tancommerce/product-bundles",
          ],
        },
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
