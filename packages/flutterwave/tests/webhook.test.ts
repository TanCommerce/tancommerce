import { expect, it } from "vite-plus/test";
import { createHmac } from "node:crypto";
import { createFlutterwavePaymentProvider } from "../src/index.ts";

// Generated independently with OpenSSL HMAC-SHA256 and standard base64 encoding.
const body =
  '{"id":"wbk_123","type":"charge.completed","data":{"id":"chg_123","reference":"ref_123","status":"succeeded"}}';
const signature = "o0Me+YeUXelVzPlDr7YlhRsogt+MfUZtwwwARUwDES0=";
const secret = "test-secret";
const provider = createFlutterwavePaymentProvider({
  marketplace: "market",
  account: "account",
  environment: "test",
});

it("verifies the documented v4 signature over exact raw bytes", async () => {
  const result = await provider.verifyWebhook({
    rawBody: new TextEncoder().encode(body),
    signatureHeader: signature,
    secret,
  });
  expect(result).toMatchObject({
    id: "wbk_123",
    type: "charge.completed",
    reference: "ref_123",
    data: { id: "chg_123", status: "succeeded" },
  });
  expect(
    await provider.verifyWebhook({ rawBody: body, signatureHeader: signature, secret }),
  ).toEqual(result);
});

it("rejects authenticated malformed payloads without inventing event identity", async () => {
  for (const rawBody of [
    "{",
    '{"id":"","type":"charge.completed","data":{}}',
    '{"id":"wbk_123","type":"charge.completed","data":null}',
  ]) {
    const signatureHeader = createHmac("sha256", secret).update(rawBody).digest("base64");
    await expect(provider.verifyWebhook({ rawBody, signatureHeader, secret })).rejects.toThrow(
      "Invalid verified Flutterwave event",
    );
  }
});

it("rejects tampering, wrong keys, malformed signatures and v3 header-only requests", async () => {
  for (const input of [
    { rawBody: `${body} `, signatureHeader: signature, secret },
    { rawBody: body, signatureHeader: signature, secret: "wrong" },
    { rawBody: body, signatureHeader: null, secret },
    { rawBody: body, signatureHeader: secret, secret },
    { rawBody: body, signatureHeader: `${signature}\n`, secret },
    { rawBody: body, signatureHeader: signature.slice(0, -1), secret },
    { rawBody: body, signatureHeader: signature.replace("+", "-"), secret },
    { rawBody: body, signatureHeader: signature, secret: "" },
  ]) {
    expect(await provider.verifyWebhook(input)).toBeNull();
  }
});
