import { execFileSync } from "node:child_process";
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
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const temp = mkdtempSync(join(tmpdir(), "tancommerce-consumer-"));
const run = (command, args, cwd = root) =>
  execFileSync(command, args, { cwd, stdio: "inherit", env: { ...process.env, NODE_PATH: "" } });

try {
  const packages = readdirSync(join(root, "packages"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(root, "packages", entry.name))
    .filter((path) => {
      try {
        const pkg = JSON.parse(readFileSync(join(path, "package.json"), "utf8"));
        return !pkg.private;
      } catch (error) {
        if (error.code === "ENOENT") {
          return false;
        }
        throw error;
      }
    });
  const cmsCorePackage = JSON.parse(
    readFileSync(join(root, ".tanstack-cms/core/package.json"), "utf8"),
  );
  const tancommercePackage = JSON.parse(
    readFileSync(join(root, "packages/core/package.json"), "utf8"),
  );
  const dependencies = {
    "@tanstack/cms-core": `file:${join(root, ".tanstack-cms/core")}`,
    // cms-core's public declarations reference this optional peer in cms-tools.d.ts.
    "@tanstack/ai": cmsCorePackage.peerDependencies["@tanstack/ai"],
    "@types/node": JSON.parse(
      readFileSync(join(root, "packages/core/node_modules/@types/node/package.json"), "utf8"),
    ).version,
    // Importing tancommerce/admin exercises the package's optional React peer.
    react: tancommercePackage.peerDependencies.react,
    "@types/react": tancommercePackage.devDependencies["@types/react"],
  };
  const imports = [];
  const runtimeImports = [];
  const packedTarballs = new Map();
  for (const path of packages) {
    const pkg = JSON.parse(readFileSync(join(path, "package.json"), "utf8"));
    run("pnpm", ["--dir", path, "pack", "--pack-destination", temp]);
    const tarball = `${pkg.name.replace(/^@/, "").replaceAll("/", "-")}-${pkg.version}.tgz`;
    packedTarballs.set(pkg.name, join(temp, tarball));
    dependencies[pkg.name] = `file:${join(temp, tarball)}`;
    const packed = JSON.parse(
      execFileSync("tar", ["-xOf", join(temp, tarball), "package/package.json"], {
        encoding: "utf8",
      }),
    );
    if (
      pkg.name === "tancommerce" &&
      packed.peerDependenciesMeta?.["@tanstack/cms-core"]?.optional !== true
    ) {
      throw new Error("The packed CMS core peer must be optional for registry installation.");
    }
    for (const key of Object.keys(packed.exports ?? {})) {
      if (key === "./package.json") {
        continue;
      }
      const specifier = pkg.name + (key === "." ? "" : key.slice(1));
      imports.push(`import * as p${imports.length} from ${JSON.stringify(specifier)};`);
      // The create package is an executable; importing it runs its CLI.
      if (!pkg.bin) {
        runtimeImports.push(specifier);
      }
    }
  }
  writeFileSync(
    join(temp, "package.json"),
    JSON.stringify({
      private: true,
      type: "module",
      packageManager: JSON.parse(readFileSync(join(root, "package.json"), "utf8")).packageManager,
      dependencies,
    }),
  );
  run("pnpm", ["install", "--ignore-scripts"], temp);
  writeFileSync(join(temp, "consumer.mts"), imports.join("\n"));
  run(process.execPath, [
    join(root, "packages/core/node_modules/typescript/bin/tsc"),
    "--ignoreConfig",
    "--noEmit",
    "--strict",
    "--module",
    "nodenext",
    "--moduleResolution",
    "nodenext",
    "--target",
    "es2022",
    "--skipLibCheck",
    // The CMS optional peer's published declaration graph contains a broken
    // relative import; still type-check the consumer entrypoint and exports.
    "true",
    join(temp, "consumer.mts"),
  ]);
  run(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `for (const id of ${JSON.stringify(runtimeImports)}) await import(id)`,
    ],
    temp,
  );

  const npmConsumer = join(temp, "npm-consumer");
  mkdirSync(npmConsumer);
  writeFileSync(
    join(npmConsumer, "package.json"),
    JSON.stringify({ private: true, type: "module" }),
  );
  const npmPackages = ["tancommerce", "@tancommerce/paystack", "@tancommerce/flutterwave"].map(
    (name) => {
      const tarball = packedTarballs.get(name);
      if (!tarball) {
        throw new Error(`Missing packed npm consumer package ${name}.`);
      }
      return tarball;
    },
  );
  run(
    "npm",
    ["install", "--ignore-scripts", "--no-audit", "--no-fund", ...npmPackages],
    npmConsumer,
  );
  run("npm", ["ls", "--depth=0"], npmConsumer);
  if (existsSync(join(npmConsumer, "node_modules/@tanstack/cms-core"))) {
    throw new Error("The npm installability consumer must not need an installed CMS peer.");
  }
  run(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      'await import("@tancommerce/paystack"); await import("@tancommerce/flutterwave");',
    ],
    npmConsumer,
  );
  process.stdout.write(
    "Packed npm provider adapters installed and imported without the CMS peer.\n",
  );
  process.stdout.write("Packed consumer imports and declarations passed.\n");
} finally {
  rmSync(temp, { recursive: true, force: true });
}
