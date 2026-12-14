import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, it } from "vite-plus/test";

it("loads tancommerce/definition as a consumer without resolving server or payment dependencies", () => {
  const packageRoot = fileURLToPath(new URL("..", import.meta.url));
  const code = `
    import { registerHooks } from "node:module";
    registerHooks({ resolve(specifier, context, nextResolve) {
      if (specifier === "stripe" || specifier.startsWith("stripe/") ||
          specifier === "@tanstack/cms-core/server" ||
          specifier.startsWith("@tanstack/cms-store-") ||
          specifier === "node:crypto" || specifier === "node:fs") {
        throw new Error("Server dependency reached from the definition: " + specifier);
      }
      return nextResolve(specifier, context);
    }});
    const definition = await import("tancommerce/definition");
    if (!definition.createTancommerceDefinition({ cart: true })) throw new Error("Missing definition");
  `;

  expect(() =>
    execFileSync(process.execPath, ["--input-type=module", "-e", code], {
      cwd: packageRoot,
      stdio: "pipe",
    }),
  ).not.toThrow();
});
