import { getCmsConfig, runWithCmsConfig } from "@tanstack/cms-core";
import { closeStore } from "@tanstack/cms-core/server";
import { sendAbandonedCartReminders } from "tancommerce";
import { abandonedCartOptions } from "../src/checkout-host.ts";
import "../src/cms.server.ts";

try {
  const options = abandonedCartOptions();
  if (!options) {
    throw new Error(
      "Cart reminders require an HTTPS site origin, a server mail adapter, and an enabled reminder feature.",
    );
  }
  const config = getCmsConfig();
  // The storefront drains the shared outbox. This short-lived command only
  // claims reminders, so storage access here must not start a background drain
  // inside the claim's SQL transaction.
  const result = await runWithCmsConfig(
    { ...config, events: { ...config.events, dispatch: "manual" } },
    () => sendAbandonedCartReminders("tancommerce", options),
  );
  process.stdout.write(JSON.stringify(result) + "\n");
  if (result.failed > 0) {
    process.exitCode = 1;
  }
} finally {
  await closeStore();
}
