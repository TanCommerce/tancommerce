import { lookup } from "node:dns/promises";
import { request } from "node:https";
import type { RequestOptions } from "node:https";
import { BlockList, isIP } from "node:net";
import type { OrderWebhookOptions } from "./order-webhooks.ts";

const blockedV4 = new BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  blockedV4.addSubnet(address, prefix, "ipv4");
}
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
const blockedV6 = new BlockList();
for (const [address, prefix] of [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
] as const) {
  blockedV6.addSubnet(address, prefix, "ipv6");
}

export function isPublicWebhookAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) {
    return !blockedV4.check(address, "ipv4");
  }
  return family === 6 && globalV6.check(address, "ipv6") && !blockedV6.check(address, "ipv6");
}

type Address = { address: string; family: number };
type Resolve = (hostname: string) => Promise<Array<Address>>;

/** Resolve once and validate every answer before selecting the connection address. */
export async function resolvePublicWebhookDestination(
  value: string,
  resolve: Resolve = (hostname) => lookup(hostname, { all: true, verbatim: true }),
) {
  const url = new URL(value);
  const hostname = url.hostname.toLowerCase();
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    url.hash ||
    !hostname.includes(".") ||
    hostname.startsWith("[") ||
    isIP(hostname) ||
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local")
  ) {
    throw new Error("Webhook destination is not allowed.");
  }
  const addresses = await resolve(hostname);
  if (
    !addresses.length ||
    addresses.some(
      ({ address, family }) => isIP(address) !== family || !isPublicWebhookAddress(address),
    )
  ) {
    throw new Error("Webhook destination is not allowed.");
  }
  const address = addresses[0];
  if (!address) {
    throw new Error("Webhook destination is not allowed.");
  }
  return { url, address };
}

const allowedHeaders = new Set([
  "content-type",
  "x-tancommerce-webhook-topic",
  "x-tancommerce-webhook-delivery",
  "x-tancommerce-webhook-signature",
  "x-tancommerce-webhook-timestamp",
]);

export function webhookRequestOptions(
  destination: Awaited<ReturnType<typeof resolvePublicWebhookDestination>>,
  headers: Record<string, string>,
  body: string,
  signal: AbortSignal,
): RequestOptions {
  const { url, address } = destination;
  return {
    protocol: "https:",
    hostname: address.address,
    family: address.family,
    servername: url.hostname,
    port: 443,
    path: url.pathname + url.search,
    method: "POST",
    headers: { ...headers, host: url.host, "content-length": Buffer.byteLength(body) },
    agent: false,
    rejectUnauthorized: true,
    signal,
  };
}

/** Create a Node HTTPS transport with DNS pinning, TLS verification and no redirects. */
export function createOrderWebhookTransport(
  options: { timeoutMs?: number } = {},
): OrderWebhookOptions["send"] {
  const timeoutMs = options.timeoutMs ?? 10_000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs >= 300_000) {
    throw new Error("Webhook timeout must be shorter than the delivery lease.");
  }
  return async ({ url: destination, headers, body }) => {
    if (Buffer.byteLength(body) > 65_536) {
      throw new Error("Webhook request is too large.");
    }
    const safeHeaders: Record<string, string> = {};
    for (const [name, value] of Object.entries(headers)) {
      const key = name.toLowerCase();
      if (
        !allowedHeaders.has(key) ||
        typeof value !== "string" ||
        value.length > 2048 ||
        /[\r\n]/.test(value)
      ) {
        throw new Error("Webhook headers are invalid.");
      }
      safeHeaders[key] = value;
    }
    const signal = AbortSignal.timeout(timeoutMs);
    const resolution = resolvePublicWebhookDestination(destination);
    const resolved = await Promise.race([
      resolution,
      new Promise<never>((_, reject) => {
        signal.addEventListener("abort", () => reject(new Error("Webhook request timed out.")), {
          once: true,
        });
      }),
    ]);
    return new Promise<{ status: number }>((resolve, reject) => {
      const req = request(webhookRequestOptions(resolved, safeHeaders, body, signal), (res) => {
        const status = res.statusCode;
        res.destroy();
        if (status === undefined) {
          reject(new Error("Webhook response was invalid."));
        } else {
          resolve({ status });
        }
      });
      req.once("error", () => reject(new Error("Webhook request failed.")));
      req.end(body);
    });
  };
}
