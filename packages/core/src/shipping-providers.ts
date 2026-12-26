import { z } from "zod";
import type { ShippingPackage } from "./shipping-checkout.ts";

const address = z.string().trim().min(1).max(500);
const relayLocation = z.union([
  address,
  z.object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) }),
]);
const minorAmount = z.int().nonnegative().safe();
const relayInput = z.object({
  origin: relayLocation,
  destination: relayLocation,
  estimatedOrderAmount: minorAmount.optional(),
});
const relayResponse = z.object({
  status: z.literal("success"),
  data: z.object({ id: z.int().positive().safe(), total_amount: minorAmount }),
});
const fezInput = z.object({
  destinationState: z.string().trim().min(1).max(100),
  pickupState: z.string().trim().min(1).max(100).optional(),
  weightKg: z.number().positive(),
});
const fezResponse = z.object({
  status: z.literal("Success"),
  cost: z.object({ state: z.string() }),
  totalCost: z.number().nonnegative(),
});

type Transport = {
  fetch?: typeof fetch;
  timeoutMs?: number;
};

type RelayOptions = Transport & { apiKey: string; baseUrl?: string };

function relayOrigin(baseUrl = "https://api.relay.chowdeck.com") {
  const url = new URL(baseUrl);
  if (
    url.protocol !== "https:" ||
    !url.hostname.endsWith(".chowdeck.com") ||
    url.username ||
    url.password ||
    url.port ||
    url.search ||
    url.hash ||
    url.pathname !== "/"
  ) {
    throw new Error("Use the HTTPS Chowdeck Relay API origin for your account.");
  }
  return url.origin;
}

async function carrierRequest<T>(
  url: string,
  headers: Record<string, string>,
  input: object | null,
  schema: z.ZodType<T>,
  { fetch: dispatch = fetch, timeoutMs = 2500 }: Transport,
): Promise<T | null> {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30_000) {
    throw new Error("Shipping quote timeout must be between 1 and 30000 milliseconds.");
  }
  try {
    const response = await dispatch(url, {
      method: input ? "POST" : "GET",
      headers: { ...headers, "content-type": "application/json", accept: "application/json" },
      ...(input ? { body: JSON.stringify(input) } : null),
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      return null;
    }
    const parsed = schema.safeParse(await response.json());
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Relay quotes use kobo. Keep fee IDs server-side for the subsequent delivery request. */
export function createChowdeckRelayQuoteClient(options: RelayOptions) {
  const apiKey = z.string().trim().min(1).parse(options.apiKey);
  const base = relayOrigin(options.baseUrl);
  return async (request: z.input<typeof relayInput>) => {
    const input = relayInput.safeParse(request);
    if (!input.success) {
      return null;
    }
    const { origin, destination, estimatedOrderAmount } = input.data;
    const quote = await carrierRequest(
      `${base}/relay/delivery/fee`,
      { authorization: `Bearer ${apiKey}` },
      {
        ...(typeof origin === "string"
          ? { source_address_string: origin }
          : { source_address: origin }),
        ...(typeof destination === "string"
          ? { destination_address_string: destination }
          : { destination_address: destination }),
        estimated_order_amount: estimatedOrderAmount,
      },
      relayResponse,
      options,
    );
    return quote
      ? {
          provider: "chowdeck-relay" as const,
          currency: "NGN" as const,
          amount: quote.data.total_amount,
          feeId: quote.data.id,
        }
      : null;
  };
}

function nairaToKobo(amount: number): number | null {
  const value = amount.toString();
  if (!/^\d+(\.\d{1,2})?$/.test(value)) {
    return null;
  }
  const [whole, fractional = ""] = value.split(".");
  const kobo = BigInt(whole) * 100n + BigInt(fractional.padEnd(2, "0"));
  return kobo <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(kobo) : null;
}

type FezOptions = Transport & {
  baseUrl: string;
  secretKey: string;
  getBearerToken: () => string | Promise<string>;
};

function fezTransport(options: FezOptions) {
  const base = new URL(options.baseUrl);
  const secretKey = z.string().trim().min(1).parse(options.secretKey);
  if (
    base.protocol !== "https:" ||
    !(base.hostname === "fezdelivery.co" || base.hostname.endsWith(".fezdelivery.co")) ||
    base.username ||
    base.password ||
    base.port ||
    base.search ||
    base.hash ||
    !["/v1", "/v1/"].includes(base.pathname)
  ) {
    throw new Error("Use the HTTPS Fez Delivery API base URL for your account.");
  }
  return async <T>(path: string, input: object | null, schema: z.ZodType<T>) => {
    let token: string;
    try {
      token = (await options.getBearerToken()).trim();
    } catch {
      return null;
    }
    return token
      ? carrierRequest(
          new URL(`/v1/${path}`, base).href,
          { authorization: `Bearer ${token}`, "secret-key": secretKey },
          input,
          schema,
          options,
        )
      : null;
  };
}

/** Fez domestic quotes use naira. Resolve the account's current bearer token on the server. */
export function createFezDeliveryQuoteClient(options: FezOptions) {
  const send = fezTransport(options);
  return async (request: z.input<typeof fezInput>) => {
    const input = fezInput.safeParse(request);
    if (!input.success) {
      return null;
    }
    const quote = await send(
      "order/cost",
      {
        state: input.data.destinationState,
        pickUpState: input.data.pickupState,
        weight: input.data.weightKg,
      },
      fezResponse,
    );
    if (
      !quote ||
      quote.cost.state.trim().toLowerCase() !== input.data.destinationState.toLowerCase()
    ) {
      return null;
    }
    const amount = nairaToKobo(quote.totalCost);
    return amount === null
      ? null
      : { provider: "fez-delivery" as const, currency: "NGN" as const, amount };
  };
}

export { createShippingCheckoutResolver, planShippingPackages } from "./shipping-checkout.ts";
export type { ShippingPackage, ShippingPackageRule, ShippingService } from "./shipping-checkout.ts";

const bookingReference = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
const contact = z.object({
  name: z.string().trim().min(1).max(200),
  phone: z.string().trim().min(5).max(30),
});
const relayBooking = z.object({
  reference: bookingReference,
  feeId: z.int().positive().safe(),
  itemType: z.string().trim().min(1).max(200),
  origin: contact,
  destination: contact,
});
const relayShipment = z.object({
  status: z.literal("success"),
  data: z.object({
    reference: bookingReference,
    status: z.string().min(1).max(100),
    tracking_url: z.url({ protocol: /^https$/ }).optional(),
  }),
});

export function createChowdeckRelayShipmentClient(options: RelayOptions) {
  const key = z.string().trim().min(1).parse(options.apiKey);
  const base = relayOrigin(options.baseUrl);
  const send = async (path: string, data: object | null, reference: string) => {
    const result = await carrierRequest(
      `${base}/relay/delivery${path}`,
      { authorization: `Bearer ${key}` },
      data,
      relayShipment,
      options,
    );
    return result?.data.reference === reference
      ? { reference, status: result.data.status, trackingUrl: result.data.tracking_url }
      : null;
  };
  return {
    async book(input: z.input<typeof relayBooking>) {
      const booking = relayBooking.parse(input);
      return send(
        "",
        {
          fee_id: booking.feeId,
          reference: booking.reference,
          item_type: booking.itemType,
          source_contact: booking.origin,
          destination_contact: booking.destination,
          user_action: "sending",
        },
        booking.reference,
      );
    },
    async track(reference: string) {
      return send(`/${bookingReference.parse(reference)}`, null, reference);
    },
  };
}

const fezBooking = fezInput.extend({
  reference: bookingReference,
  destination: contact,
  destinationAddress: address,
  pickupAddress: address.optional(),
  itemDescription: z.string().trim().min(1).max(500),
  itemValueKobo: minorAmount,
  weightKg: z.int().positive().safe(),
});
const fezBooked = z.object({
  status: z.literal("Success"),
  orderNos: z.record(z.string(), bookingReference),
});
const fezTracked = z.object({
  status: z.literal("Success"),
  order: z.object({ orderNo: bookingReference, orderStatus: z.string().min(1).max(100) }),
});
const fezFound = z.object({
  status: z.literal("Success"),
  data: z.object({ orderNumber: bookingReference, waybillNumber: bookingReference }),
});

export function createFezDeliveryShipmentClient(options: FezOptions) {
  const send = fezTransport(options);
  const track = async (reference: string) => {
    const number = bookingReference.parse(reference);
    const result = await send(`order/track/${number}`, null, fezTracked);
    return result?.order.orderNo === number
      ? { reference: number, status: result.order.orderStatus }
      : null;
  };
  return {
    async book(input: z.input<typeof fezBooking>) {
      const booking = fezBooking.parse(input);
      const kobo = BigInt(booking.itemValueKobo);
      const value = `${kobo / 100n}.${(kobo % 100n).toString().padStart(2, "0")}`;
      const result = await send(
        "order",
        [
          {
            uniqueID: booking.reference,
            BatchID: booking.reference,
            waybillNumber: booking.reference,
            recipientAddress: booking.destinationAddress,
            recipientState: booking.destinationState,
            recipientName: booking.destination.name,
            recipientPhone: booking.destination.phone,
            pickUpState: booking.pickupState,
            pickUpAddress: booking.pickupAddress,
            itemDescription: booking.itemDescription,
            valueOfItem: value,
            weight: booking.weightKg,
            isItemCod: false,
          },
        ],
        fezBooked,
      );
      const reference = result?.orderNos[booking.reference];
      return reference ? { reference, status: "booked" } : null;
    },
    async findByWaybill(reference: string) {
      const waybill = bookingReference.parse(reference);
      const result = await send(`orders/search/${waybill}`, null, fezFound);
      return result?.data.waybillNumber === waybill ? track(result.data.orderNumber) : null;
    },
    track,
  };
}

type PackageSelection = Pick<ShippingPackage, "id" | "variantIds">;

export function createChowdeckRelayShippingPackage(
  options: RelayOptions,
  config: PackageSelection & {
    origin: z.input<typeof relayLocation>;
    destination: (
      context: Parameters<ShippingPackage["quote"]>[1],
    ) => z.input<typeof relayLocation> | null | Promise<z.input<typeof relayLocation> | null>;
  },
): ShippingPackage {
  const quote = createChowdeckRelayQuoteClient(options);
  return {
    id: config.id,
    carrier: "chowdeck-relay",
    variantIds: config.variantIds,
    async quote(items, context) {
      if (context.currency !== "NGN" || context.checkoutDestination?.country !== "NG") {
        return null;
      }
      const destination = await config.destination(context);
      const estimatedOrderAmount = items.reduce((total, item) => total + item.lineSubtotal, 0);
      if (!destination || !Number.isSafeInteger(estimatedOrderAmount)) {
        return null;
      }
      const offer = await quote({ origin: config.origin, destination, estimatedOrderAmount });
      return offer
        ? {
            amount: offer.amount,
            currency: offer.currency,
            revision: JSON.stringify([
              "chowdeck-relay",
              config.origin,
              destination,
              estimatedOrderAmount,
            ]),
          }
        : null;
    },
  };
}

const kilogramsPerUnit = { kg: 1, g: 0.001, lbs: 0.45359237, oz: 0.028349523125 } as const;

export function createFezDeliveryShippingPackage(
  options: FezOptions,
  config: PackageSelection & {
    pickupState?: string;
    destinationState: (region: string) => string | null;
  },
): ShippingPackage {
  const quote = createFezDeliveryQuoteClient(options);
  return {
    id: config.id,
    carrier: "fez-delivery",
    variantIds: config.variantIds,
    async quote(items, context) {
      const location = context.checkoutDestination;
      if (context.currency !== "NGN" || location?.country !== "NG" || !location.region) {
        return null;
      }
      const destinationState = config.destinationState(location.region);
      let kilograms = 0;
      for (const item of items) {
        if (item.weight === undefined || item.weightUnit === undefined) {
          return null;
        }
        kilograms += item.weight * item.quantity * kilogramsPerUnit[item.weightUnit];
      }
      // Fez booking accepts whole kilograms. Quote the same package weight.
      const weightKg = Math.ceil(kilograms);
      if (!destinationState || !Number.isSafeInteger(weightKg) || weightKg < 1) {
        return null;
      }
      const payload = { destinationState, pickupState: config.pickupState, weightKg };
      const offer = await quote(payload);
      return offer
        ? {
            amount: offer.amount,
            currency: offer.currency,
            revision: JSON.stringify(["fez-delivery", payload]),
          }
        : null;
    },
  };
}

/** Build a paid-order package callback. Always compare a fresh fee with the accepted package amount. */
export function createChowdeckRelayPaidPackage(
  options: RelayOptions,
  config: {
    quote: z.input<typeof relayInput>;
    acceptedAmount: number;
    originContact: z.input<typeof contact>;
    destinationContact: z.input<typeof contact>;
    itemType: string;
  },
) {
  const quote = createChowdeckRelayQuoteClient(options);
  const shipment = createChowdeckRelayShipmentClient(options);
  return {
    carrier: "chowdeck-relay" as const,
    async book(reference: string) {
      const fee = await quote(config.quote);
      if (!fee || fee.amount !== config.acceptedAmount) {
        return null;
      }
      return shipment.book({
        reference,
        feeId: fee.feeId,
        origin: config.originContact,
        destination: config.destinationContact,
        itemType: config.itemType,
      });
    },
    reconcile: (reference: string) => shipment.track(reference),
    track: (reference: string) => shipment.track(reference),
  };
}

/** Quote the same destination, origin state and whole-kilogram weight used for booking. */
export function createFezDeliveryPaidPackage(
  options: FezOptions,
  config: Omit<z.input<typeof fezBooking>, "reference"> & { acceptedAmount: number },
) {
  const quote = createFezDeliveryQuoteClient(options);
  const shipment = createFezDeliveryShipmentClient(options);
  return {
    carrier: "fez-delivery" as const,
    async book(reference: string) {
      const fee = await quote({
        destinationState: config.destinationState,
        pickupState: config.pickupState,
        weightKg: config.weightKg,
      });
      return fee?.amount === config.acceptedAmount ? shipment.book({ ...config, reference }) : null;
    },
    reconcile: (reference: string) => shipment.findByWaybill(reference),
    track: (reference: string) => shipment.track(reference),
  };
}
