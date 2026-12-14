import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";

it("reports registry and package-version install failures and allows a corrected retry", async () => {
  const root = mkdtempSync(join(tmpdir(), "tancommerce-install-failure-"));
  const project = join(root, "app");
  const store = join(root, "store");
  mkdirSync(project);
  const manifestPath = join(project, "package.json");
  const manifest = {
    name: "tancommerce-install-probe",
    private: true,
    dependencies: { "@tancommerce/create": "0.1.0-alpha.2" },
  };
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

  let outageRequests = 0;
  const outage = createServer((_request, response) => {
    outageRequests += 1;
    response.writeHead(503, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: "planned registry outage" }));
  });

  const install = (registry: string) =>
    new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
      const child = spawn("pnpm", ["install", "--registry", registry, "--store-dir", store], {
        cwd: project,
        env: {
          ...process.env,
          NO_PROXY: `${process.env.NO_PROXY ?? process.env.no_proxy ?? ""},127.0.0.1,localhost`,
          no_proxy: `${process.env.no_proxy ?? process.env.NO_PROXY ?? ""},127.0.0.1,localhost`,
          PNPM_CONFIG_FETCH_RETRIES: "0",
          PNPM_CONFIG_FETCH_TIMEOUT: "5000",
          PNPM_CONFIG_MANAGE_PACKAGE_MANAGER_VERSIONS: "false",
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      const timeout = setTimeout(() => child.kill("SIGKILL"), 120_000);
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
      child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
      child.once("error", (error) => {
        clearTimeout(timeout);
        reject(error);
      });
      child.once("close", (status) => {
        clearTimeout(timeout);
        resolve({ status, stdout, stderr });
      });
    });
  const output = (result: Awaited<ReturnType<typeof install>>) =>
    `${result.stdout}\n${result.stderr}`;

  try {
    await new Promise<void>((resolve) => {
      outage.listen(0, "127.0.0.1", () => resolve());
    });
    const address = outage.address();
    if (!address || typeof address === "string") {
      throw new Error("Registry fixture did not bind");
    }
    const unavailable = await install(`http://127.0.0.1:${address.port}`);
    expect(unavailable.status).not.toBe(0);
    expect(output(unavailable)).toContain("@tancommerce/create");
    expect(output(unavailable)).toContain("503");
    expect(outageRequests).toBeGreaterThan(0);
    await new Promise<void>((resolve, reject) => {
      outage.close((error) => {
        if (error) {
          reject(error);
        } else {
          resolve();
        }
      });
    });

    const installed = await install("https://registry.npmjs.org/");
    expect(installed.status, output(installed)).toBe(0);
    expect(
      JSON.parse(
        readFileSync(join(project, "node_modules/@tancommerce/create/package.json"), "utf8"),
      ).version,
    ).toBe("0.1.0-alpha.2");

    manifest.dependencies["@tancommerce/create"] = "0.1.0-alpha.999";
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    const mismatch = await install("https://registry.npmjs.org/");
    expect(mismatch.status).not.toBe(0);
    expect(output(mismatch)).toContain("0.1.0-alpha.999");

    manifest.dependencies["@tancommerce/create"] = "0.1.0-alpha.2";
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    const retried = await install("https://registry.npmjs.org/");
    expect(retried.status, output(retried)).toBe(0);
    expect(
      JSON.parse(
        readFileSync(join(project, "node_modules/@tancommerce/create/package.json"), "utf8"),
      ).version,
    ).toBe("0.1.0-alpha.2");
  } finally {
    if (outage.listening) {
      await new Promise<void>((resolve) => {
        outage.close(() => resolve());
      });
    }
    rmSync(root, { recursive: true, force: true });
  }
}, 300_000);
