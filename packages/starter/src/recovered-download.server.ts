import { consumeRecoveredDownloadDelivery, prepareRecoveredDownloadDelivery } from "tancommerce";
import { recoveryOptions } from "./checkout-host.ts";
import { commerce } from "./cms.definition.ts";
import { deliverPrivateDownload, grantIdSchema, unavailable } from "./private-download.server.ts";

/** Resolve the recovered order cookie again before consuming the private grant. */
export async function handleStarterRecoveredDownload(request: Request, grantId: string) {
  const options = recoveryOptions();
  if (!options || !grantIdSchema.safeParse(grantId).success) {
    return unavailable();
  }
  return deliverPrivateDownload({
    prepare: () => prepareRecoveredDownloadDelivery(request, options, grantId),
    consume: (count) =>
      consumeRecoveredDownloadDelivery(commerce.name, request, options, grantId, count),
  });
}
