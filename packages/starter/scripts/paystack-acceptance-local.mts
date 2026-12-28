import { randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { z } from "zod";
import { closeStore, commitDocument } from "@tanstack/cms-core/server";
import { createScopedPaymentProviderRegistry } from "tancommerce/payment-provider";
import { handleProviderPaymentWebhook } from "tancommerce";
import { createPaystackHostedProvider } from "../../paystack/src/hosted-provider.ts";
import { addToCart, cmsCheckoutRequest } from "./../src/checkout-host.ts";
import { createStorefrontCms } from "./../src/checkout-server.ts";
import type { ProviderPaymentWebhookOptions } from "tancommerce";
import type { PaymentProviderScope } from "tancommerce/payment-provider";

const configuredBaseDir = process.env.PAYSTACK_ACCEPTANCE_DIR;
if (!configuredBaseDir || !isAbsolute(configuredBaseDir)) {
  throw new Error("Set PAYSTACK_ACCEPTANCE_DIR to a private absolute directory for local state.");
}
const baseDir = resolve(configuredBaseDir);
mkdirSync(baseDir, { recursive: true, mode: 0o700 });
if ((statSync(baseDir).mode & 0o077) !== 0) {
  throw new Error("PAYSTACK_ACCEPTANCE_DIR must not grant access to group or other users.");
}
const dataDir = join(baseDir, `pglite-${process.pid}`);
const statePath = join(baseDir, "paystack-checkout.json");
const statusPath = join(baseDir, "paystack-status.json");
const localOrigin = "http://127.0.0.1:5176";
const tunnelOrigin = process.env.PAYSTACK_TUNNEL_ORIGIN;
if (!tunnelOrigin || new URL(tunnelOrigin).protocol !== "https:") {
  throw new Error("A temporary HTTPS tunnel origin is required");
}
const routeToken = readFileSync(join(baseDir, "route-token"), "utf8").trim();
if (!/^[A-Za-z0-9_-]{32,128}$/.test(routeToken)) {
  throw new Error("The local route-token file must contain a random URL-safe token.");
}
const returnUrl = new URL(`/r/${routeToken}/return`, tunnelOrigin).href;

function parseEnvValue(source: string, name: string) {
  const row = source.split(/\r?\n/).find((line) => line.startsWith(`${name}=`));
  if (!row) {
    return "";
  }
  const value = row.slice(name.length + 1).trim();
  return (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
    ? value.slice(1, -1)
    : value;
}
const sourceEnv = readFileSync(new URL("../.env", import.meta.url), "utf8");
const apiKey = parseEnvValue(sourceEnv, "PAYSTACK_SECRET_KEY");
const webhookSecret = parseEnvValue(sourceEnv, "PAYSTACK_WEBHOOK_SECRET");
if (!apiKey.startsWith("sk_test_") || !webhookSecret.startsWith("whsec_")) {
  throw new Error("Paystack test credentials are unavailable or use an unsupported webhook scheme");
}

const paystackEnvelopeSchema = z.object({ status: z.literal(true), data: z.unknown() });
const subaccountListSchema = z.array(
  z.object({ currency: z.string(), subaccount_code: z.string() }),
);
const subaccountDetailSchema = z.object({
  integration: z.number().int().safe(),
  managed_by_integration: z.number().int().safe(),
  domain: z.enum(["test", "live"]),
  subaccount_code: z.string(),
});

async function paystackGet<T extends z.ZodType>(path: string, dataSchema: T): Promise<z.output<T>> {
  const response = await fetch(`https://api.paystack.co${path}`, {
    method: "GET",
    headers: { authorization: `Bearer ${apiKey}` },
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  const payload: unknown = await response.json();
  const envelope = paystackEnvelopeSchema.safeParse(payload);
  if (!response.ok || !envelope.success) {
    throw new Error("Paystack account readback failed");
  }
  return dataSchema.parse(envelope.data.data);
}

mkdirSync(dataDir, { recursive: true, mode: 0o700 });
process.env.TANCOMMERCE_DATA_DIR = dataDir;
process.env.TANCOMMERCE_SITE_ORIGIN = localOrigin;
process.env.TANCOMMERCE_SHOPPER_SECRET = randomBytes(32).toString("base64url");

const subaccounts = await paystackGet("/subaccount?perPage=30", subaccountListSchema);
const accountSubaccount = subaccounts.find((entry) => entry.currency === "NGN");
if (!accountSubaccount) {
  throw new Error("No NGN test subaccount is available to establish the integration scope");
}
const subaccountCode = accountSubaccount.subaccount_code;
const accountDetail = await paystackGet(
  `/subaccount/${encodeURIComponent(subaccountCode)}`,
  subaccountDetailSchema,
);
const accountId = accountDetail.integration;
if (
  accountDetail.managed_by_integration !== accountId ||
  accountDetail.domain !== "test" ||
  accountDetail.subaccount_code !== subaccountCode
) {
  throw new Error("Paystack test integration scope could not be bound from the account response");
}
const scope: PaymentProviderScope = {
  marketplace: "tancommerce-local-test",
  account: String(accountId),
  environment: "test",
};
async function assertAccount(candidate: Readonly<PaymentProviderScope>) {
  if (
    candidate.marketplace !== scope.marketplace ||
    candidate.account !== scope.account ||
    candidate.environment !== "test"
  ) {
    return false;
  }
  const detail = await paystackGet(
    `/subaccount/${encodeURIComponent(subaccountCode)}`,
    subaccountDetailSchema,
  );
  return (
    detail.integration === accountId &&
    detail.managed_by_integration === accountId &&
    detail.domain === "test" &&
    detail.subaccount_code === subaccountCode
  );
}

const registry = createScopedPaymentProviderRegistry();
const bundle = createPaystackHostedProvider({
  apiKey,
  scope,
  webhook: { scheme: "current" },
  verifiedCurrencies: ["NGN"],
  allowedCallbackOrigins: [tunnelOrigin],
  assertAccount,
});
registry.register(scope, bundle.provider);
const webhookOptions: ProviderPaymentWebhookOptions = {
  registry,
  scope,
  providerId: "paystack",
  signatureHeaderName: "Paystack-Signature",
  secret: webhookSecret,
  eventTypes: ["charge.success"],
  verify: bundle.verify,
};
const providerCheckout = {
  registry,
  scope,
  providerId: "paystack",
  requirements: { style: "hosted" as const, currency: "NGN", paymentMethods: [], features: [] },
  successUrl: returnUrl,
  cancelUrl: returnUrl,
  verify: bundle.verify,
};
createStorefrontCms({
  dataDir,
  dev: true,
  roles: { recovery: [] },
  providerCheckout,
  providerWebhooks: { paystack: webhookOptions },
});

const productId = "paystack-acceptance-product";
const variantId = "paystack-acceptance-variant";
await commitDocument("product", productId, {
  title: "Sandbox acceptance item",
  description: "A test-mode item for provider acceptance.",
  published: true,
});
await commitDocument("product_variant", variantId, {
  product: productId,
  sku: "PAYSTACK-ACCEPTANCE",
  priceCents: 10_000,
  currency: "NGN",
  inventory: 1,
  trackInventory: false,
  stockStatus: "in_stock",
  isActive: true,
  published: true,
});

const app = createServer((incoming, outgoing) => {
  void handleWebhookRequest(incoming, outgoing);
});
async function handleWebhookRequest(
  incoming: IncomingMessage,
  outgoing: ServerResponse<IncomingMessage>,
) {
  const path = new URL(incoming.url ?? "/", localOrigin).pathname;
  if (incoming.method !== "POST" || path !== "/api/paystack/webhook") {
    outgoing.writeHead(404, { "cache-control": "no-store" }).end();
    return;
  }
  const chunks: Array<Uint8Array> = [];
  let length = 0;
  for await (const chunk of incoming) {
    const part = Buffer.from(chunk);
    length += part.length;
    if (length > 1_048_576) {
      outgoing.writeHead(413).end();
      return;
    }
    chunks.push(part);
  }
  const headers = new Headers();
  for (const key of ["content-type", "paystack-signature", "x-paystack-signature"]) {
    const value = incoming.headers[key];
    if (typeof value === "string") {
      headers.set(key, value);
    }
  }
  try {
    const request = new Request(new URL(path, localOrigin), {
      method: "POST",
      headers,
      body: Buffer.concat(chunks),
    });
    const response = await handleProviderPaymentWebhook(request, webhookOptions);
    outgoing.writeHead(response.status, { "cache-control": "no-store" }).end();
    process.stdout.write(`TanCommerce Paystack webhook HTTP ${response.status}\n`);
  } catch {
    outgoing.writeHead(503, { "cache-control": "no-store" }).end();
    process.stdout.write("TanCommerce Paystack webhook handler unavailable\n");
  }
}
app.headersTimeout = 10_000;
app.requestTimeout = 25_000;
await new Promise<void>((resolve, reject) => {
  app.once("error", reject);
  app.listen(5176, "127.0.0.1", () => resolve());
});

const cartResponse = await addToCart(
  new Request(new URL("/checkout/cart", localOrigin), {
    method: "POST",
    headers: { origin: localOrigin },
    body: new URLSearchParams({ variantId }),
  }),
);
if (cartResponse.status !== 303) {
  throw new Error("Could not create isolated Paystack cart");
}
const cookie = cartResponse.headers.get("set-cookie")?.split(";")[0];
if (!cookie) {
  throw new Error("Shopper session was not created");
}
const request = new Request(new URL("/checkout", localOrigin), {
  headers: { origin: localOrigin, cookie },
});
async function readPayload<T>(response: Response, schema: z.ZodType<T>): Promise<T> {
  const payload: unknown = await response.json();
  return schema.parse(payload);
}
const quoteSchema = z.object({ result: z.object({ version: z.string() }).optional() });
const confirmedSchema = z.object({ result: z.object({ id: z.string() }).optional() });
const checkoutStartedSchema = z.object({
  result: z
    .object({ status: z.string(), url: z.string().optional(), checkoutId: z.string().optional() })
    .optional(),
});
const checkoutStatusSchema = z.object({
  result: z
    .object({
      paymentStatus: z.string().optional(),
      fulfillmentStatus: z.string().nullable().optional(),
      orderId: z.string().nullable().optional(),
    })
    .optional(),
});
const quoteResponse = await cmsCheckoutRequest(request, "tancommerceGetCheckoutQuote", {});
const quote = await readPayload(quoteResponse, quoteSchema);
if (!quote.result?.version) {
  throw new Error("Server quote is unavailable");
}
const confirmResponse = await cmsCheckoutRequest(
  request,
  "tancommerceConfirmCheckout",
  { quoteVersion: quote.result.version, requestId: randomUUID() },
  "POST",
);
const confirmed = await readPayload(confirmResponse, confirmedSchema);
const checkoutId = confirmed.result?.id;
if (!confirmResponse.ok || !checkoutId) {
  throw new Error("Checkout confirmation failed");
}
const startResponse = await cmsCheckoutRequest(
  request,
  "tancommerceStartProviderCheckout",
  { checkoutId, customerEmail: "sandbox-buyer@example.com", providerId: "paystack" },
  "POST",
);
const started = await readPayload(startResponse, checkoutStartedSchema);
if (
  !startResponse.ok ||
  started.result?.status !== "ready" ||
  typeof started.result.url !== "string"
) {
  throw new Error(
    `Provider checkout initialization did not complete (${started.result?.status ?? "unknown"})`,
  );
}
writeFileSync(
  statePath,
  JSON.stringify({ checkoutId, url: started.result.url, amount: 10_000, currency: "NGN" }),
  { mode: 0o600 },
);
writeFileSync(join(baseDir, "paystack-cookie.txt"), cookie, { mode: 0o600 });
writeFileSync(statusPath, JSON.stringify({ paymentStatus: "pending", orderCreated: false }), {
  mode: 0o600,
});
process.stdout.write(
  "Paystack hosted test checkout created for NGN 100.00; checkout URL saved locally.\n",
);

let polling = false;
const poll = async () => {
  if (polling) {
    return;
  }
  polling = true;
  try {
    const response = await cmsCheckoutRequest(request, "tancommerceGetCheckoutStatus", {
      checkoutId,
    });
    const body = await readPayload(response, checkoutStatusSchema);
    const result = body.result;
    if (result) {
      const status = {
        paymentStatus: result.paymentStatus,
        fulfillmentStatus: result.fulfillmentStatus,
        orderCreated: Boolean(result.orderId),
        checkoutId,
      };
      writeFileSync(statusPath, JSON.stringify(status), { mode: 0o600 });
      if (result.paymentStatus === "paid") {
        process.stdout.write("TanCommerce recorded the Paystack payment and order.\n");
      }
    }
  } catch {
    process.stdout.write("TanCommerce status readback is temporarily unavailable.\n");
  } finally {
    polling = false;
  }
};
const timer = setInterval(() => void poll(), 5000);
process.stdout.write("Paystack webhook host is listening on loopback port 5176.\n");
const shutdown = async () => {
  clearInterval(timer);
  await closeStore();
  await new Promise<void>((resolve) => {
    app.close(() => {
      resolve();
    });
  });
  process.exit(0);
};
process.once("SIGINT", () => void shutdown());
process.once("SIGTERM", () => void shutdown());
