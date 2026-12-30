import {
  chmodSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, it } from "vite-plus/test";

it("keeps demo hosting tools out of generated starter dependencies", () => {
  const root = mkdtempSync(join(tmpdir(), "tancommerce-template-test-"));
  try {
    const script = fileURLToPath(new URL("../scripts/build-template.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [script], {
      encoding: "utf8",
      timeout: 25_000,
      env: { ...process.env, TANCOMMERCE_TEMPLATE_OUTPUT_ROOT: root },
    });
    expect(result.status, result.stderr).toBe(0);
    expect(existsSync(join(root, "template/src/cms.renderers.tsx"))).toBe(false);
    expect(readFileSync(join(root, "template/vite.config.ts"), "utf8")).not.toContain(
      'renderers: "../cms.renderers.tsx"',
    );
    expect(existsSync(join(root, "template-checkout/src/cms.renderers.tsx"))).toBe(true);
    expect(
      readFileSync(join(root, "template-checkout/src/cms.renderers.tsx"), "utf8"),
    ).not.toContain("ProductAddOnFieldsInput");
    expect(existsSync(join(root, "template/src/private-download-files-input.tsx"))).toBe(false);
    expect(existsSync(join(root, "template/src/routes/api.private-download-files.ts"))).toBe(false);
    expect(existsSync(join(root, "template-checkout/src/private-download-files-input.tsx"))).toBe(
      true,
    );
    expect(existsSync(join(root, "template-checkout/src/routes/admin.download-report.tsx"))).toBe(
      true,
    );
    expect(
      readFileSync(join(root, "template-checkout/src/staff-checkout.definition.ts"), "utf8"),
    ).toContain('route("/download-report", "./admin.download-report.tsx")');
    expect(
      existsSync(join(root, "template-checkout/src/routes/api.private-download-files.ts")),
    ).toBe(true);
    expect(readFileSync(join(root, "template-checkout/vite.config.ts"), "utf8")).toContain(
      'renderers: "../cms.renderers.tsx"',
    );
    const checkoutReadme = readFileSync(join(root, "template-checkout/README.md"), "utf8");
    expect(checkoutReadme).toContain("Merchant inventory alerts");
    expect(checkoutReadme).toContain("upload private download files");
    expect(checkoutReadme).toContain("fail closed when it would expose a public URL");
    expect(checkoutReadme).toContain("only after that release is available and verified");
    expect(checkoutReadme).toContain("Downloads report");
    expect(checkoutReadme).toContain("case-insensitive product-title substring");
    expect(checkoutReadme).toContain("up to 5,000 recorded events per request");
    expect(checkoutReadme).toContain("Asynchronous emailed exports");
    expect(
      readFileSync(join(root, "template-checkout/src/routes/admin.download-report.tsx"), "utf8"),
    ).toContain("Download report CSV");
    expect(
      readFileSync(join(root, "template-checkout/src/routes/admin.download-report.tsx"), "utf8"),
    ).toContain('name="productSearch"');
    expect(checkoutReadme).toContain(
      "quantities at or below the store-wide out-of-stock threshold are unavailable",
    );
    for (const template of ["template", "template-checkout", "template-checkout-stable"]) {
      expect(
        readFileSync(join(root, template, "src/bundle-storefront.server.ts"), "utf8"),
      ).not.toContain("@tancommerce/product-bundles");
    }
    for (const template of ["template-checkout", "template-checkout-stable"]) {
      expect(readFileSync(join(root, template, "src/checkout-server.ts"), "utf8")).not.toContain(
        "cartBundles",
      );
      expect(readFileSync(join(root, template, "src/cms.server.ts"), "utf8")).not.toContain(
        "@tancommerce/product-bundles",
      );
    }
    for (const template of ["template", "template-checkout"]) {
      expect(existsSync(join(root, template, "src/woo-bundle-import.tsx"))).toBe(false);
      expect(
        readFileSync(join(root, template, "src/product-bundle-components-input.tsx"), "utf8"),
      ).not.toContain("WooBundleImport");
      expect(existsSync(join(root, template, "src/product-add-on-fields-input.tsx"))).toBe(false);
      expect(existsSync(join(root, template, "src/product-add-on-structured-fields.tsx"))).toBe(
        false,
      );
      const shopperOrders = readFileSync(
        join(root, template, "src/routes/account.orders.tsx"),
        "utf8",
      );
      const staffOrders = readFileSync(join(root, template, "src/routes/admin.orders.tsx"), "utf8");
      expect(shopperOrders).toContain("backorderedQuantity");
      expect(shopperOrders).toContain("on backorder");
      expect(staffOrders).toContain("backorderedQuantity");
      expect(staffOrders).toContain("on backorder");
      const guestRecovery =
        template === "template-checkout"
          ? readFileSync(join(root, template, "src/routes/checkout.recovery.order.tsx"), "utf8")
          : "";
      expect(guestRecovery.includes("backorderedQuantity")).toBe(template === "template-checkout");
      expect(guestRecovery.includes("on backorder")).toBe(template === "template-checkout");
      const manifest: { devDependencies: Record<string, string> } = JSON.parse(
        readFileSync(join(root, template, "package.json"), "utf8"),
      );
      expect(manifest.devDependencies).not.toHaveProperty("@cloudflare/vite-plugin");
      expect(manifest.devDependencies).not.toHaveProperty("cf");
      expect(manifest.devDependencies).not.toHaveProperty("@cloudflare/workers-types");
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);

it("seeds only a fresh starter database and leaves an existing database alone", () => {
  const root = mkdtempSync(join(tmpdir(), "tancommerce-first-run-"));
  try {
    const bin = join(root, "bin");
    const fresh = join(root, "fresh");
    const existing = join(root, "existing");
    mkdirSync(bin);
    mkdirSync(fresh);
    mkdirSync(join(existing, ".data"), { recursive: true });
    const pnpm = join(bin, "pnpm");
    writeFileSync(pnpm, "#!/bin/sh\nmkdir .data\nprintf seeded > .data/proof\n");
    chmodSync(pnpm, 0o755);
    const script = fileURLToPath(new URL("../scripts/seed-if-fresh.mjs", import.meta.url));
    const run = (cwd: string) =>
      spawnSync(process.execPath, [script], {
        cwd,
        encoding: "utf8",
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
      });
    expect(run(fresh).status).toBe(0);
    expect(readFileSync(join(fresh, ".data/proof"), "utf8")).toBe("seeded");
    expect(run(fresh).status).toBe(0);
    expect(run(existing).status).toBe(0);
    expect(existsSync(join(existing, ".data/proof"))).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
