import { expect, it } from "vite-plus/test";
import {
  cmsOperation,
  confirmCart,
  createCart,
  providerConnectionCheck,
  providerWebhookVerifier,
} from "./checkout-host-fixture.ts";
import { handleStarterProviderWebhook } from "../src/provider-webhooks.server.ts";

it("exposes only the configured provider label through the owner-bound checkout route", async () => {
  const shopperCookie = await createCart();
  const checkoutId = await confirmCart(shopperCookie);
  const response = await cmsOperation(
    "tancommerceListPaymentProviders",
    { checkoutId },
    shopperCookie,
  );
  expect(response.status).toBe(200);
  const body = await response.json();
  expect(body).toEqual({
    result: [
      {
        id: "fixture-provider",
        label: "Fixture payment",
        currency: "USD",
        style: "hosted",
        paymentMethods: [],
        features: [],
        marketplace: null,
      },
    ],
  });
  expect(JSON.stringify(body)).not.toContain("private-merchant-account");
  const otherShopperCookie = await createCart();
  expect(
    (await cmsOperation("tancommerceListPaymentProviders", { checkoutId }, otherShopperCookie))
      .status,
  ).toBe(404);
});

it("mounts configured webhook handling with raw body and returns a retryable-safe failure", async () => {
  providerWebhookVerifier.mockClear();
  const rawBody = '{"event":"charge.success","data":{"reference":"order-reference"}}';
  const response = await handleStarterProviderWebhook(
    new Request("https://store.example.test/api/paystack/webhook", {
      method: "POST",
      headers: { "x-paystack-signature": "not-a-valid-signature" },
      body: rawBody,
    }),
    "paystack",
  );
  expect(response.status).toBe(401);
  expect(providerWebhookVerifier).toHaveBeenCalledOnce();
  const verifiedInput = providerWebhookVerifier.mock.calls[0]?.[0];
  expect(verifiedInput?.rawBody).toEqual(new TextEncoder().encode(rawBody));
  expect(verifiedInput).toMatchObject({
    signatureHeader: "not-a-valid-signature",
    secret: "fixture-webhook-secret",
  });
  expect(await response.text()).toBe("");
});

it("keeps provider credential checks staff-authorized, read-only and secret-free", async () => {
  providerConnectionCheck.mockClear();
  const input = { providerId: "fixture-provider" };
  const deniedList = await cmsOperation(
    "tancommerceListPaymentProviderConnections",
    {},
    "test-staff=editor",
  );
  expect(deniedList.status).toBe(200);
  expect(await deniedList.json()).toEqual({ result: [] });
  const listed = await cmsOperation(
    "tancommerceListPaymentProviderConnections",
    {},
    "test-staff=granted",
  );
  expect(listed.status).toBe(200);
  const listedBody = await listed.json();
  expect(listedBody).toEqual({
    result: [{ providerId: "fixture-provider", label: "Fixture payment" }],
  });
  expect(JSON.stringify(listedBody)).not.toContain("private-merchant-account");
  expect(
    (await cmsOperation("tancommerceCheckPaymentProviderConnection", input, "test-staff=editor"))
      .status,
  ).toBe(403);
  expect(providerConnectionCheck).not.toHaveBeenCalled();

  const allowed = await cmsOperation(
    "tancommerceCheckPaymentProviderConnection",
    input,
    "test-staff=granted",
  );
  expect(allowed.status).toBe(200);
  const body = await allowed.json();
  expect(body).toEqual({
    result: {
      providerId: "fixture-provider",
      label: "Fixture payment",
      status: "authenticated",
    },
  });
  expect(JSON.stringify(body)).not.toContain("private-merchant-account");
  expect(providerConnectionCheck).toHaveBeenCalledOnce();

  providerConnectionCheck.mockRejectedValueOnce(new Error("provider-secret-error"));
  const failed = await cmsOperation(
    "tancommerceCheckPaymentProviderConnection",
    input,
    "test-staff=granted",
  );
  const failure = await failed.text();
  expect(failed.status).toBe(500);
  expect(failure).not.toContain("provider-secret-error");
});
