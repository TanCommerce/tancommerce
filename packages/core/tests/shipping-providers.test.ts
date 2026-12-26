import { describe, expect, it, vi } from "vite-plus/test";
import {
  createChowdeckRelayQuoteClient,
  createChowdeckRelayShippingPackage,
  createChowdeckRelayShipmentClient,
  createShippingCheckoutResolver,
  planShippingPackages,
  createFezDeliveryShippingPackage,
  createFezDeliveryShipmentClient,
  createFezDeliveryQuoteClient,
} from "../src/shipping-providers.ts";

const relayInput = {
  origin: { latitude: 6.6, longitude: 3.35 },
  destination: "Ikeja, Lagos, Nigeria",
  estimatedOrderAmount: 90_000,
};
const fezInput = { destinationState: "FCT", pickupState: "Lagos", weightKg: 2.5 };

describe("Chowdeck Relay quotes", () => {
  it("requests the fee without booking and returns the provider total in kobo", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        status: "success",
        data: { id: 42, total_amount: 80_000, delivery_amount: 70_000 },
      }),
    );
    const quote = createChowdeckRelayQuoteClient({ apiKey: "fixture", fetch: request });
    await expect(quote(relayInput)).resolves.toEqual({
      provider: "chowdeck-relay",
      currency: "NGN",
      amount: 80_000,
      feeId: 42,
    });
    expect(request).toHaveBeenCalledExactlyOnceWith(
      "https://api.relay.chowdeck.com/relay/delivery/fee",
      expect.objectContaining({
        method: "POST",
        redirect: "error",
        body: JSON.stringify({
          source_address: relayInput.origin,
          destination_address_string: relayInput.destination,
          estimated_order_amount: 90_000,
        }),
        headers: expect.objectContaining({ authorization: "Bearer fixture" }),
      }),
    );
  });

  it("rejects invalid coordinates, unavailable rates, and malformed amounts", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(
        Response.json({ status: "success", data: { id: 42, total_amount: 0.5 } }),
      );
    const quote = createChowdeckRelayQuoteClient({ apiKey: "fixture", fetch: request });
    await expect(
      quote({ ...relayInput, origin: { latitude: 91, longitude: 0 } }),
    ).resolves.toBeNull();
    expect(request).not.toHaveBeenCalled();
    await expect(quote(relayInput)).resolves.toBeNull();
    await expect(quote(relayInput)).resolves.toBeNull();
  });

  it("makes an expired network request unavailable", async () => {
    const request = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      const signal = init?.signal;
      if (!signal) {
        throw new Error("Missing shipping deadline");
      }
      return new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new Error("Provider deadline exceeded")), {
          once: true,
        });
      });
    });
    const quote = createChowdeckRelayQuoteClient({
      apiKey: "fixture",
      fetch: request,
      timeoutMs: 10,
    });
    await expect(quote(relayInput)).resolves.toBeNull();
    expect(request.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  });
});

describe("Fez Delivery quotes", () => {
  const baseUrl = "https://apisandbox.fezdelivery.co/v1";
  it("uses the current account token and converts the published all-in total exactly", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        status: "Success",
        cost: { state: "FCT", cost: 6181.25 },
        totalCost: 6756.25,
      }),
    );
    const quote = createFezDeliveryQuoteClient({
      baseUrl,
      secretKey: "fixture",
      getBearerToken: () => "current",
      fetch: request,
    });
    await expect(quote(fezInput)).resolves.toEqual({
      provider: "fez-delivery",
      currency: "NGN",
      amount: 675_625,
    });
    expect(request).toHaveBeenCalledExactlyOnceWith(
      `${baseUrl}/order/cost`,
      expect.objectContaining({
        body: JSON.stringify({ state: "FCT", pickUpState: "Lagos", weight: 2.5 }),
        headers: expect.objectContaining({
          authorization: "Bearer current",
          "secret-key": "fixture",
        }),
      }),
    );
  });

  it("fails closed when the provider omits the all-in total or quotes a different state", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({ status: "Success", cost: { state: "FCT", cost: 100 } }),
      )
      .mockResolvedValueOnce(
        Response.json({ status: "Success", cost: { state: "Lagos" }, totalCost: 100 }),
      );
    const quote = createFezDeliveryQuoteClient({
      baseUrl,
      secretKey: "fixture",
      getBearerToken: () => "current",
      fetch: request,
    });
    await expect(quote(fezInput)).resolves.toBeNull();
    await expect(quote(fezInput)).resolves.toBeNull();
  });

  it("rejects a non-Fez origin before sending credentials", () => {
    expect(() =>
      createFezDeliveryQuoteClient({
        baseUrl: "https://fezdelivery.co.example.test/v1",
        secretKey: "fixture",
        getBearerToken: () => "current",
      }),
    ).toThrow("Fez Delivery API base URL");
  });
});

it("quotes Relay and Fez packages together and excludes an incomplete bundle", async () => {
  const relay = vi
    .fn<typeof fetch>()
    .mockImplementation(async () =>
      Response.json({ status: "success", data: { id: 70, total_amount: 80_000 } }),
    );
  const fez = vi
    .fn<typeof fetch>()
    .mockImplementation(async () =>
      Response.json({ status: "Success", cost: { state: "Lagos" }, totalCost: 1065 }),
    );
  const origin = "Ikeja warehouse";
  const baseUrl = "https://apisandbox.fezdelivery.co/v1";
  const relayPackage = createChowdeckRelayShippingPackage(
    { apiKey: "fixture", fetch: relay },
    {
      id: "relay",
      variantIds: ["relay-item"],
      origin,
      destination: () => "Shopper address, Lagos",
    },
  );
  const fezPackage = createFezDeliveryShippingPackage(
    {
      baseUrl,
      secretKey: "fixture",
      getBearerToken: () => "fixture",
      fetch: fez,
    },
    {
      id: "fez",
      variantIds: ["fez-item"],
      destinationState: (state) => (state === "LA" ? "Lagos" : null),
    },
  );
  const resolve = createShippingCheckoutResolver({
    services: [
      {
        methodId: "combined",
        packages: ({ items }) =>
          planShippingPackages(items, [
            {
              claims: ({ variantId }) => variantId === "relay-item",
              createPackage: (variantIds) => ({ ...relayPackage, variantIds }),
            },
            {
              claims: ({ variantId }) => variantId === "relay-item" || variantId === "fez-item",
              createPackage: (variantIds) => ({ ...fezPackage, variantIds }),
            },
          ]),
      },
    ],
    price: (_input, selected) => ({
      shipping: selected?.amount ?? 0,
      discount: 0,
      tax: 0,
      ...(selected ? { shippingMethodId: selected.methodId } : null),
    }),
  });
  const line = {
    productId: "product",
    quantity: 2,
    currency: "NGN",
    unitAmount: 50_000,
    lineSubtotal: 100_000,
    requiresShipping: true,
    taxStatus: "none" as const,
    taxClass: "",
    weight: 650,
    weightUnit: "g" as const,
  };
  const input = {
    availableHostShippingMethodIds: ["combined"],
    currency: "NGN",
    subtotal: 200_000,
    items: [
      { ...line, variantId: "relay-item" },
      { ...line, variantId: "fez-item" },
    ],
    checkoutDestination: { country: "NG", region: "LA" },
    request: new Request("https://shop.example"),
    shippingTaxClass: { mode: "inherit" as const, classOrder: [] },
  };
  const discovery = await resolve(input);
  expect(discovery?.shippingOffers?.[0]).toMatchObject({
    methodId: "combined",
    amount: 186_500,
    packages: [
      { id: "relay", amount: 80_000 },
      { id: "fez", amount: 106_500 },
    ],
  });
  expect(fez.mock.calls[0]?.[1]?.body).toBe(JSON.stringify({ state: "Lagos", weight: 2 }));
  const selected = { ...input, shippingMethodId: "combined" };
  expect(await resolve(selected)).toMatchObject({
    shipping: 186_500,
    shippingMethodId: "combined",
  });
  fez.mockResolvedValueOnce(new Response(null, { status: 503 }));
  expect(await resolve(selected)).toBeNull();
  expect(
    await resolve({ ...selected, items: [...input.items, { ...line, variantId: "unassigned" }] }),
  ).toBeNull();
});

it("books and retrieves Relay and Fez shipments with private references", async () => {
  const relay = vi.fn<typeof fetch>().mockImplementation(async () =>
    Response.json({
      status: "success",
      data: {
        reference: "tc-relay",
        status: "preparing",
        tracking_url: "https://track.chowdeck.com/example",
      },
    }),
  );
  const contact = { name: "Shipping Fixture", phone: "08000000000" };
  const relayClient = createChowdeckRelayShipmentClient({ apiKey: "fixture", fetch: relay });
  const relayBooking = await relayClient.book({
    reference: "tc-relay",
    feeId: 42,
    itemType: "books",
    origin: contact,
    destination: contact,
  });
  expect(relayBooking).toMatchObject({ reference: "tc-relay", status: "preparing" });
  await relayClient.track("tc-relay");
  expect(relay.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([
    ["https://api.relay.chowdeck.com/relay/delivery", "POST"],
    ["https://api.relay.chowdeck.com/relay/delivery/tc-relay", "GET"],
  ]);

  const fez = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ status: "Success", orderNos: { "tc-fez": "FEZ1" } }))
    .mockResolvedValueOnce(
      Response.json({ status: "Success", data: { orderNumber: "FEZ1", waybillNumber: "tc-fez" } }),
    )
    .mockResolvedValueOnce(
      Response.json({ status: "Success", order: { orderNo: "FEZ1", orderStatus: "Dispatched" } }),
    );
  const fezClient = createFezDeliveryShipmentClient({
    baseUrl: "https://apisandbox.fezdelivery.co/v1",
    secretKey: "fixture",
    getBearerToken: () => "fixture",
    fetch: fez,
  });
  expect(
    await fezClient.book({
      ...fezInput,
      weightKg: 3,
      reference: "tc-fez",
      destination: contact,
      destinationAddress: "Fixture address",
      itemDescription: "Books",
      itemValueKobo: 9105,
    }),
  ).toEqual({ reference: "FEZ1", status: "booked" });
  expect(fez.mock.calls[0]?.[1]?.body).toContain('"valueOfItem":"91.05"');
  expect(await fezClient.findByWaybill("tc-fez")).toEqual({
    reference: "FEZ1",
    status: "Dispatched",
  });
});
