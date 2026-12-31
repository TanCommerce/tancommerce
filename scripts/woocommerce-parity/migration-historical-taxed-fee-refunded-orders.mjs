import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { planHistoricalTaxedFeeRefundedOrders } from "./migration-historical-refunded-orders.mjs";

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 3) {
      throw new Error();
    }
    const report = planHistoricalTaxedFeeRefundedOrders(
      JSON.parse(await readFile(process.argv[2], "utf8")),
    );
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  } catch {
    process.stderr.write("Unable to validate historical taxed fee refunds.\n");
    process.exitCode = 1;
  }
}
