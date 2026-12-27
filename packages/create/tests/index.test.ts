import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vite-plus/test";

test("generates a checkout starter using the compatible TanCommerce release", () => {
  const directory = mkdtempSync(join(tmpdir(), "tancommerce-create-registry-"));
  try {
    const project = join(directory, "shop");
    const cli = fileURLToPath(new URL("../src/index.ts", import.meta.url));
    const result = spawnSync(process.execPath, [cli, project, "--checkout"], { encoding: "utf8" });
    expect(result.status).toBe(0);
    const manifest = JSON.parse(readFileSync(join(project, "package.json"), "utf8"));
    expect(manifest.dependencies.tancommerce).toBe("0.4.0");
    expect(existsSync(join(project, "src/start.ts"))).toBe(false);
    expect(existsSync(join(project, "src/routes/admin.currency-presentation.tsx"))).toBe(false);
    expect(existsSync(join(project, "src/routes/account.subscription.tsx"))).toBe(false);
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

test("keeps an empty destination retryable after a missing core candidate", () => {
  const root = mkdtempSync(join(tmpdir(), "tancommerce-create-retry-"));
  try {
    const project = join(root, "shop");
    const missingCandidate = join(root, "missing.tgz");
    const candidate = join(root, "candidate.tgz");
    mkdirSync(project);
    const cli = fileURLToPath(new URL("../src/index.ts", import.meta.url));
    const failed = spawnSync(process.execPath, [cli, project, "--core-tarball", missingCandidate], {
      encoding: "utf8",
    });
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain("Core candidate does not exist or is not a file");
    expect(readdirSync(project)).toEqual([]);
    expect(readdirSync(root)).toEqual(["shop"]);

    writeFileSync(candidate, "test-owned package candidate");
    const retried = spawnSync(process.execPath, [cli, project, "--core-tarball", candidate], {
      encoding: "utf8",
    });
    expect(retried.status, retried.stderr).toBe(0);
    const manifest = JSON.parse(readFileSync(join(project, "package.json"), "utf8"));
    expect(manifest.dependencies.tancommerce).toBe(`file:${candidate}`);
    expect(readdirSync(root).sort()).toEqual(["candidate.tgz", "shop"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("rejects mixing the published catalog and registry checkout smoke profiles", () => {
  const script = fileURLToPath(new URL("../scripts/smoke.mjs", import.meta.url));
  const result = spawnSync(
    process.execPath,
    [script, "--published-catalog", "--registry-checkout"],
    {
      encoding: "utf8",
    },
  );

  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain("Choose either the published catalog profile");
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

test("generates a catalog starter compatible with the stable 0.x release", () => {
  const directory = mkdtempSync(join(tmpdir(), "tancommerce-create-catalog-"));
  try {
    const project = join(directory, "shop");
    const cli = fileURLToPath(new URL("../src/index.ts", import.meta.url));
    const result = spawnSync(process.execPath, [cli, project], { encoding: "utf8" });
    expect(result.status).toBe(0);
    expect(readFileSync(join(project, "src/routes/products.$productId.tsx"), "utf8")).toContain(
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
    const manifest = JSON.parse(readFileSync(join(project, "package.json"), "utf8"));
    expect(manifest.dependencies.tancommerce).toBe("0.1.0");
    expect(existsSync(join(project, "public/demo-mug.png"))).toBe(true);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
