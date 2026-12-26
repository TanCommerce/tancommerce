import { handleShipmentWebhook } from "tancommerce";
import type { TanCommerceOptions } from "tancommerce";

type Carrier = "chowdeck-relay" | "fez-delivery";
let config:
  | {
      shipping: TanCommerceOptions["orderShipping"];
      secrets?: Partial<Record<Carrier, string>>;
    }
  | undefined;

export function configureShipmentWebhooks(
  shipping: TanCommerceOptions["orderShipping"],
  secrets: Partial<Record<Carrier, string>> | undefined,
) {
  config = { shipping, secrets };
}

export function handleStarterShipmentWebhook(request: Request, carrier: string) {
  if (carrier !== "chowdeck-relay" && carrier !== "fez-delivery") {
    return new Response(null, { status: 404 });
  }
  const secret = config?.secrets?.[carrier];
  const shipping = config?.shipping;
  return secret && shipping
    ? handleShipmentWebhook(request, { carrier, secret, shipping })
    : new Response(null, { status: 503 });
}
