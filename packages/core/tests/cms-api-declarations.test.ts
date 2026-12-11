import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "vite-plus/test";

test("prepared CMS server functions retain portable release and role output types", () => {
  const declarations = readFileSync(
    fileURLToPath(new URL("../../../.tanstack-cms/api/dist/start.d.ts", import.meta.url)),
    "utf8",
  );
  for (const [name, type] of [
    ["releasesList", "ReleaseRecord"],
    ["releasesGoLive", "ReleaseRecord"],
    ["releasesRollback", "ReleaseRecord"],
    ["listUserRoleMappings", "UserRoleMappingRecord"],
    ["setUserRole", "UserRoleMappingRecord"],
  ]) {
    const signature = declarations.split(`export declare const ${name}:`)[1]?.split(";\nexport")[0];
    expect(signature, name).toContain("@tanstack/cms-core/storage");
    expect(signature, name).toContain(type);
  }
});
