import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { planHistoricalAccountOrders } from "./migration-historical-guest-orders.mjs";

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 3) {
      throw new Error("Expected a manifest.");
    }
    const plan = planHistoricalAccountOrders(JSON.parse(await readFile(process.argv[2], "utf8")));
    process.stdout.write(JSON.stringify(plan, null, 2) + "\n");
    if (!plan.request) {
      process.exitCode = 1;
    }
  } catch {
    process.stderr.write("Unable to validate historical account order inputs.\n");
    process.exitCode = 2;
  }
}
