import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vite-plus/test";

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
