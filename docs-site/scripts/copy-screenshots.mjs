import { cp } from "node:fs/promises";
await cp("screenshots", "dist/screenshots", { recursive: true });
await cp("brand-mark.svg", "dist/brand-mark.svg");
