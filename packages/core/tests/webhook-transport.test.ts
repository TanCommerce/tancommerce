import { expect, it, vi } from "vite-plus/test";
import {
  createOrderWebhookTransport,
  isPublicWebhookAddress,
  resolvePublicWebhookDestination,
  webhookRequestOptions,
} from "../src/webhook-transport.ts";

it.each([
  "0.0.0.0",
  "10.1.2.3",
  "100.64.0.1",
  "127.0.0.1",
  "169.254.169.254",
  "172.16.0.1",
  "192.168.1.1",
  "192.0.2.1",
  "198.18.0.1",
  "224.0.0.1",
  "::",
  "::1",
  "::ffff:127.0.0.1",
  "fc00::1",
  "fe80::1",
  "2001:db8::1",
  "2002:7f00:1::1",
  "64:ff9b::7f00:1",
  "not-an-address",
])("rejects nonpublic address %s", (address) => {
  expect(isPublicWebhookAddress(address)).toBe(false);
});

it("accepts public addresses and pins the connection to a validated DNS answer", async () => {
  const resolve = vi.fn(async () => [
    { address: "2606:4700:4700::1111", family: 6 },
    { address: "1.1.1.1", family: 4 },
  ]);
  const destination = await resolvePublicWebhookDestination(
    "https://merchant.example/hooks?a=1",
    resolve,
  );
  expect(resolve).toHaveBeenCalledWith("merchant.example");
  const options = webhookRequestOptions(
    destination,
    { "content-type": "application/json" },
    "{}",
    new AbortController().signal,
  );
  expect(options).toMatchObject({
    hostname: "2606:4700:4700::1111",
    family: 6,
    servername: "merchant.example",
    port: 443,
    path: "/hooks?a=1",
    method: "POST",
    agent: false,
    rejectUnauthorized: true,
    headers: { host: "merchant.example", "content-length": 2 },
  });
});

it("rejects mixed, empty and mismatched DNS answers", async () => {
  for (const addresses of [
    [],
    [
      { address: "1.1.1.1", family: 4 },
      { address: "127.0.0.1", family: 4 },
    ],
    [{ address: "1.1.1.1", family: 6 }],
  ]) {
    await expect(
      resolvePublicWebhookDestination("https://merchant.example/hooks", async () => addresses),
    ).rejects.toThrow();
  }
});

it.each([
  "http://merchant.example/hooks",
  "https://localhost/hooks",
  "https://x.local/hooks",
  "https://127.0.0.1/hooks",
  "https://2130706433/hooks",
  "https://[::1]/hooks",
  "https://user:pass@merchant.example/hooks",
  "https://merchant.example:8443/hooks",
  "https://merchant.example/hooks#fragment",
])("rejects unsafe URL %s before DNS", async (url) => {
  const resolve = vi.fn(async () => [{ address: "1.1.1.1", family: 4 }]);
  await expect(resolvePublicWebhookDestination(url, resolve)).rejects.toThrow();
  expect(resolve).not.toHaveBeenCalled();
});

it("rejects unsafe headers, oversized bodies and lease-length timeouts", async () => {
  expect(() => createOrderWebhookTransport({ timeoutMs: 300_000 })).toThrow();
  const send = createOrderWebhookTransport();
  await expect(
    send({
      url: "https://merchant.example",
      headers: { host: "localhost" },
      body: "{}",
      deliveryId: "test",
    }),
  ).rejects.toThrow();
  await expect(
    send({
      url: "https://merchant.example",
      headers: { "content-type": "x\r\ny" },
      body: "{}",
      deliveryId: "test",
    }),
  ).rejects.toThrow();
  await expect(
    send({
      url: "https://merchant.example",
      headers: {},
      body: "x".repeat(65_537),
      deliveryId: "test",
    }),
  ).rejects.toThrow();
});
