import { z } from "zod";
import { cmsCheckoutRequest } from "./checkout-host.ts";
import { savedShippingAddresses } from "./saved-shipping-addresses.ts";
import { getShopperIdentity } from "./shopper-session.ts";

export async function readSavedShippingAddresses(request: Request) {
  try {
    if ((await getShopperIdentity(request))?.kind !== "account") {
      return null;
    }
    const response = await cmsCheckoutRequest(request, "tancommerceListMyShippingAddresses", {});
    if (!response.ok) {
      return null;
    }
    return (
      z.object({ result: savedShippingAddresses }).safeParse(await response.json()).data?.result ??
      null
    );
  } catch {
    return null;
  }
}
