import { getCmsConfig, runWithCmsConfig } from "@tanstack/cms-core";
import { closeStore } from "@tanstack/cms-core/server";
import { getMailAdapter, noopMailAdapter, sendAbandonedCartReminders } from "tancommerce";
import { abandonedCartOptions } from "../src/checkout-host.ts";
import "../src/cms.server.ts";

try {
  const options = abandonedCartOptions();
  if (!options) {
    throw new Error("Enable TANCOMMERCE_ABANDONED_CART and configure an HTTPS site origin.");
  }
  if (getMailAdapter() === noopMailAdapter) {
    throw new Error("Configure a server mail adapter before running cart reminders.");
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
