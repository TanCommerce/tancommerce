import { expect, it } from "vite-plus/test";
import { build } from "vite";
import { isBuiltin } from "node:module";

it("bundles the public money API for browsers without server modules", async () => {
  const serverImports = new Set<string>();
  await build({
    configFile: false,
    logLevel: "silent",
    plugins: [
      {
        name: "money-browser-entry",
        enforce: "pre",
        resolveId: (id) => {
          if (isBuiltin(id)) {
            serverImports.add(id);
          }
          return id === "virtual:money-client" ? "\0money-client" : undefined;
        },
        load: (id) =>
          id === "\0money-client" ? 'export { formatMoney } from "tancommerce/money";' : undefined,
      },
    ],
    build: {
      write: false,
      rollupOptions: {
        input: "virtual:money-client",
      },
    },
  });
  expect([...serverImports]).toEqual([]);
});
