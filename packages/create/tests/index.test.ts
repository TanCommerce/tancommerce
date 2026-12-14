import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vite-plus/test";

test("generates a checkout starter using the published TanCommerce release", () => {
  const directory = mkdtempSync(join(tmpdir(), "tancommerce-create-registry-"));
  try {
    const project = join(directory, "shop");
    const cli = fileURLToPath(new URL("../src/index.ts", import.meta.url));
    const result = spawnSync(process.execPath, [cli, project, "--checkout"], { encoding: "utf8" });
    expect(result.status).toBe(0);
    const manifest = JSON.parse(readFileSync(join(project, "package.json"), "utf8"));
    expect(manifest.dependencies.tancommerce).toBe("0.1.0-alpha.1");
    expect(existsSync(join(project, "src/routes/checkout.tsx"))).toBe(true);
    expect(existsSync(join(project, "src/routes/api.stripe.webhook.ts"))).toBe(true);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("refuses to scaffold into a directory containing a user's file", () => {
  const directory = mkdtempSync(join(tmpdir(), "tancommerce-create-test-"));
  try {
    const existing = join(directory, "package.json");
    writeFileSync(existing, '{"name":"existing"}\n');
    const cli = fileURLToPath(new URL("../src/index.ts", import.meta.url));
    const result = spawnSync(process.execPath, [cli, directory], { encoding: "utf8" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Choose a new or empty directory");
    expect(readFileSync(existing, "utf8")).toBe('{"name":"existing"}\n');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("generates checkout wiring and configuration for an explicitly selected core candidate", () => {
  const directory = mkdtempSync(join(tmpdir(), "tancommerce-create-checkout-"));
  try {
    const candidate = join(directory, "candidate.tgz");
    const project = join(directory, "shop");
    writeFileSync(candidate, "candidate placeholder");
    const cli = fileURLToPath(new URL("../src/index.ts", import.meta.url));
    const result = spawnSync(process.execPath, [cli, project, "--core-tarball", candidate], {
      encoding: "utf8",
    });
    expect(result.status).toBe(0);
    const manifest = JSON.parse(readFileSync(join(project, "package.json"), "utf8"));
    expect(manifest.dependencies.tancommerce).toBe(`file:${candidate}`);
    expect(existsSync(join(project, "src/routes/checkout.tsx"))).toBe(true);
    expect(existsSync(join(project, "src/routes/api.stripe.webhook.ts"))).toBe(true);
    expect(existsSync(join(project, "public/demo-mug.png"))).toBe(true);
    expect(readFileSync(join(project, ".env.example"), "utf8")).toContain("STRIPE_WEBHOOK_SECRET");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("generates a catalog starter compatible with the published alpha", () => {
  const directory = mkdtempSync(join(tmpdir(), "tancommerce-create-catalog-"));
  try {
    const project = join(directory, "shop");
    const cli = fileURLToPath(new URL("../src/index.ts", import.meta.url));
    const result = spawnSync(process.execPath, [cli, project], { encoding: "utf8" });
    expect(result.status).toBe(0);
    expect(readFileSync(join(project, "src/routes/products.$productId.tsx"), "utf8")).not.toContain(
      '"tancommerce/money"',
    );
    expect(readFileSync(join(project, "src/cart-drawer.tsx"), "utf8")).not.toContain(
      '"tancommerce/money"',
    );
    expect(readFileSync(join(project, "src/checkout-routes.ts"), "utf8")).toContain(
      "/products/$productId",
    );
    expect(readFileSync(join(project, "src/routes/index.tsx"), "utf8")).toContain(
      "/products/$productId",
    );
    expect(existsSync(join(project, "public/demo-mug.png"))).toBe(true);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
