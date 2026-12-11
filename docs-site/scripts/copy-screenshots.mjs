import { cp } from "node:fs/promises";
await cp("screenshots", "dist/screenshots", { recursive: true });
