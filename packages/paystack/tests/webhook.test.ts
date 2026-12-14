import { createHmac } from "node:crypto";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { createPaystackPaymentProvider } from "../src/index.ts";

const scope = { marketplace: "market", account: "account", environment: "test" } as const;
const body = '{"event":"charge.success","data":{"id":7,"reference":"ref_123","status":"success"}}';
const timestamp = 1_760_270_400;
// Independently generated with OpenSSL.
const modern =
  "0375af41e0a11272b26fe8514beb80926350ef176a81cea7b6bdad81c6644150d0c048cfc3b66319c95f3c2c6591900fa73ae74edb04f940574578cfb591e12b";
const legacy =
  "8242b6f4ff721ec0be943eb92ac21d86936008bdea41e8d61a822d90df70e0c2da05fc8b808aa4be2bf038c44f62499bf2d73bc676bda57f9c44804cba2dcf6f";
afterEach(() => vi.useRealTimers());

it("validates a current timestamped signature over exact bytes", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(timestamp * 1000);
  const provider = createPaystackPaymentProvider(scope, { scheme: "current" });
  const input = {
    rawBody: body,
    signatureHeader: `t=${timestamp},v1=whk_fixture:${modern}`,
    secret: "whsec_test",
  };
  expect(await provider.verifyWebhook(input)).toMatchObject({
    type: "charge.success",
    reference: "ref_123",
  });
  expect(await provider.verifyWebhook({ ...input, rawBody: body + " " })).toBeNull();
  vi.setSystemTime((timestamp + 301) * 1000);
  expect(await provider.verifyWebhook(input)).toBeNull();
  vi.setSystemTime((timestamp - 301) * 1000);
  expect(await provider.verifyWebhook(input)).toBeNull();
});

it("accepts an active rotated signing secret and rejects malformed headers and downgrades", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(timestamp * 1000);
  const provider = createPaystackPaymentProvider(scope, {
    scheme: "current",
    previousSigningSecrets: ["whsec_test"],
  });
  const header = `t=${timestamp},v1=whk_new:${"0".repeat(128)},v1=whk_old:${modern}`;
  expect(
    await provider.verifyWebhook({ rawBody: body, signatureHeader: header, secret: "whsec_new" }),
  ).not.toBeNull();
  for (const signatureHeader of [
    legacy,
    `t=${timestamp},t=${timestamp},v1=whk_old:${modern}`,
    `t=${timestamp},v1=whk_old:${modern.toUpperCase()}`,
    null,
  ]) {
    expect(
      await provider.verifyWebhook({ rawBody: body, signatureHeader, secret: "whsec_new" }),
    ).toBeNull();
  }
});

it("uses legacy raw-body signatures only when explicitly configured", async () => {
  const provider = createPaystackPaymentProvider(scope, { scheme: "legacy" });
  const input = {
    rawBody: body,
    signatureHeader: legacy,
    secret: "sk_test",
    headers: new Headers({ "x-paystack-signature": legacy }),
  };
  const first = await provider.verifyWebhook(input);
  expect(first).toMatchObject({ type: "charge.success", reference: "ref_123" });
  expect(await provider.verifyWebhook(input)).toEqual(first);
  expect(await provider.verifyWebhook({ ...input, secret: "sk_wrong" })).toBeNull();
  expect(
    await provider.verifyWebhook({
      ...input,
      signatureHeader: createHmac("sha512", "bad").update(body).digest("hex"),
    }),
  ).toBeNull();
  expect(await provider.verifyWebhook({ ...input, rawBody: body + " " })).toBeNull();
  expect(
    await provider.verifyWebhook({
      ...input,
      headers: new Headers({ "x-paystack-signature": legacy, "paystack-signature": "invalid" }),
    }),
  ).toBeNull();
  expect(await provider.verifyWebhook({ ...input, headers: undefined })).toBeNull();
});
