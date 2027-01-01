import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { closeStore, commitDocument, runEventDispatch } from "@tanstack/cms-core/server";
import {
  handleStripeCheckoutWebhook,
  recordStripeMarketplaceSellerRecovery,
  processStripeMarketplaceOrder,
  refreshStripeMarketplaceSellerCapability,
} from "tancommerce";
import {
  beginSellerOnboarding,
  completeSellerOnboarding,
} from "../../core/src/marketplace-onboarding.ts";
import {
  previewMarketplaceRefund,
  reserveMarketplaceRefund,
} from "../../core/src/marketplace-refund-reservation.ts";
import {
  processStripeMarketplaceRefund,
  readMarketplaceRefundStatus,
} from "../../core/src/marketplace-refund-dispatch.ts";
import { verifyStripeRecipientOnboardingEvidence } from "../../core/src/payment-provider/stripe-recipient-onboarding.ts";
import { addToCart, cmsCheckoutRequest } from "../src/checkout-host.ts";
import { createStorefrontCms } from "../src/checkout-server.ts";
import { createSandboxSellerRecovery } from "./stripe-sandbox-recovery.mts";
import { recordSandboxSellerRecoveryBatch } from "./stripe-seller-recovery-batch.mts";

const envPath = new URL("../.env", import.meta.url);
type CmsPayload = {
  result?: {
    version?: unknown;
    id?: unknown;
    checkoutId?: unknown;
    url?: unknown;
    paymentStatus?: unknown;
    orderId?: unknown;
  };
};

async function readCmsPayload(response: Response): Promise<CmsPayload> {
  const body: unknown = await response.json();
  return z
    .object({
      result: z
        .object({
          version: z.unknown().optional(),
          id: z.unknown().optional(),
          checkoutId: z.unknown().optional(),
          url: z.unknown().optional(),
          paymentStatus: z.unknown().optional(),
          orderId: z.unknown().optional(),
        })
        .optional(),
    })
    .parse(body);
}

function readEnvValue(name: string) {
  const row = readFileSync(envPath, "utf8")
    .split(/\r?\n/)
    .find((line: string) => new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=`).test(line));
  if (!row) {
    return "";
  }
  const value = row.replace(/^\s*(?:export\s+)?[A-Za-z_][A-Za-z0-9_]*\s*=\s*/, "").trim();
  return (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
    ? value.slice(1, -1)
    : value;
}

const refundCase = process.env.TANCOMMERCE_STRIPE_REFUND_CASE ?? "full";
const recoveryEnabled = process.env.TANCOMMERCE_STRIPE_VERIFY_SELLER_RECOVERY === "1";
if (refundCase !== "full" && refundCase !== "partial") {
  throw new Error("TANCOMMERCE_STRIPE_REFUND_CASE must be full or partial.");
}
const secretKey = readEnvValue("STRIPE_SECRET_KEY");
if (!/^sk_test_[A-Za-z0-9]+$/.test(secretKey)) {
  throw new Error("A Stripe test secret is required; live keys are refused.");
}
process.env.STRIPE_SECRET_KEY = secretKey;
process.env.TANCOMMERCE_SHOPPER_SECRET = randomBytes(32).toString("base64url");
process.env.TANCOMMERCE_RECOVERY_KEY = randomBytes(32).toString("base64url");

async function stripeRead(path: string, version?: string) {
  const headers = new Headers({ authorization: `Bearer ${secretKey}` });
  if (version) {
    headers.set("stripe-version", version);
  }
  const response = await fetch(`https://api.stripe.com${path}`, {
    headers,
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error("Stripe readback failed.");
  }
  return payload;
}

const stripeRecipientSchema = z.object({
  id: z.string().regex(/^acct_[A-Za-z0-9]+$/),
  object: z.literal("v2.core.account"),
  livemode: z.boolean(),
  closed: z.boolean().optional(),
  applied_configurations: z.array(z.string()),
  identity: z.object({ country: z.string().optional() }).optional(),
  defaults: z.object({ currency: z.string().optional() }).optional(),
  metadata: z.record(z.string(), z.string()).optional(),
  configuration: z
    .object({
      recipient: z
        .object({
          applied: z.boolean().optional(),
          capabilities: z
            .object({
              stripe_balance: z
                .object({
                  stripe_transfers: z.object({ status: z.string().optional() }).optional(),
                })
                .optional(),
            })
            .optional(),
        })
        .optional(),
    })
    .optional(),
});

async function readStripeRecipient(recipientId: string) {
  const url = new URL(
    `/v2/core/accounts/${encodeURIComponent(recipientId)}`,
    "https://api.stripe.com",
  );
  for (const [index, include] of ["configuration.recipient", "identity", "defaults"].entries()) {
    url.searchParams.set(`include[${index}]`, include);
  }
  return stripeRecipientSchema.parse(
    await stripeRead(`${url.pathname}${url.search}`, "2026-11-18.endive"),
  );
}

async function updateStripeRecipientMetadata(
  recipient: z.infer<typeof stripeRecipientSchema>,
  binding: string | null,
) {
  const url = new URL(
    `/v2/core/accounts/${encodeURIComponent(recipient.id)}`,
    "https://api.stripe.com",
  );
  const metadata = binding
    ? { ...recipient.metadata, tancommerce_onboarding_binding: binding }
    : { tancommerce_onboarding_binding: null };
  const response = await fetch(url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${secretKey}`,
      "content-type": "application/json",
      "stripe-version": "2026-11-18.endive",
    },
    body: JSON.stringify({
      metadata,
      include: ["configuration.recipient", "identity", "defaults"],
    }),
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error("Stripe test recipient binding update failed.");
  }
  return stripeRecipientSchema.parse(payload);
}

function stripeRecipientBinding(input: {
  sellerSubject: string;
  challengeToken: string;
  accountRequestId: string;
}) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        "tancommerce-stripe-recipient-onboarding-v1",
        scope.marketplace,
        scope.account,
        scope.environment,
        input.sellerSubject,
        input.challengeToken,
        input.accountRequestId,
        "US",
        "USD",
      ]),
    )
    .digest("hex");
}

const platform = z
  .object({ id: z.string().regex(/^acct_[A-Za-z0-9]+$/) })
  .parse(await stripeRead("/v1/account"));
const scope = {
  marketplace: "tancommerce-sandbox-acceptance",
  account: platform.id,
  environment: "test" as const,
};

const accountListSchema = z.object({ data: z.array(z.object({ id: z.string() })) });
const accountList = accountListSchema.parse(await stripeRead("/v1/accounts?limit=100"));
const eligibleRecipients = [] as Array<z.infer<typeof stripeRecipientSchema>>;
for (const account of accountList.data) {
  const recipient = await readStripeRecipient(account.id);
  const capability =
    recipient.configuration?.recipient?.capabilities?.stripe_balance?.stripe_transfers?.status;
  const metadata = recipient.metadata ?? {};
  const metadataIsSafeToRestore =
    Object.keys(metadata).length === 0 ||
    (Object.keys(metadata).length === 1 &&
      /^[a-f0-9]{64}$/.test(metadata.tancommerce_onboarding_binding ?? ""));
  if (
    recipient.livemode === false &&
    recipient.closed === false &&
    recipient.applied_configurations.length === 1 &&
    recipient.applied_configurations[0] === "recipient" &&
    recipient.identity?.country?.toUpperCase() === "US" &&
    recipient.defaults?.currency?.toUpperCase() === "USD" &&
    recipient.configuration?.recipient?.applied === true &&
    capability === "active" &&
    metadataIsSafeToRestore
  ) {
    eligibleRecipients.push(recipient);
  }
}
eligibleRecipients.sort((left, right) => left.id.localeCompare(right.id));
if (eligibleRecipients.length < 2) {
  throw new Error("Two unbound, active Stripe test recipients are not available.");
}
const acceptanceRecipients = eligibleRecipients.slice(0, 2);
process.stdout.write("stripe_test_recipients=2,active,US/USD,reused\n");

const dataDir = mkdtempSync(join(tmpdir(), "tancommerce-stripe-marketplace-"));
chmodSync(dataDir, 0o700);
process.env.TANCOMMERCE_DATA_DIR = dataDir;

const sellers = [
  { id: "stripe-sandbox-seller-a", variantId: "stripe-sandbox-variant-a" },
  { id: "stripe-sandbox-seller-b", variantId: "stripe-sandbox-variant-b" },
] as const;
const sellerSubjects = new Map<string, string>();
const recipientIds = new Map<string, string>();
const originalRecipientBindings = new Map<string, string | null>();
const accountRequests = new Map<string, string>();
const testBindingDigests = new Map<string, string>();
const variantsToSellers = new Map<string, string>(
  sellers.map((seller) => [seller.variantId, seller.id]),
);
let checkoutUrl: string | null = null;
let webhookCount = 0;
let webhookStatus: number | null = null;
let webhookSessionId: string | null = null;
let webhookCheckoutAttemptId: string | null = null;

const server = createServer((incoming, outgoing) => {
  void routeRequest(incoming, outgoing);
});
async function routeRequest(incoming: IncomingMessage, outgoing: ServerResponse<IncomingMessage>) {
  const path = new URL(incoming.url ?? "/", `http://127.0.0.1`).pathname;
  if (incoming.method === "GET" && path === "/go" && checkoutUrl) {
    outgoing.writeHead(302, { location: checkoutUrl, "cache-control": "no-store" }).end();
    return;
  }
  if (incoming.method === "GET" && path === "/checkout/result") {
    outgoing.writeHead(200, {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
    });
    outgoing.end("Stripe test payment submitted. TanCommerce is confirming the order.");
    return;
  }
  if (incoming.method === "POST" && path === "/api/stripe/webhook") {
    const chunks: Array<Uint8Array> = [];
    let length = 0;
    for await (const chunk of incoming) {
      const part = Buffer.from(chunk);
      length += part.length;
      if (length > 1_048_576) {
        outgoing.writeHead(413, { "cache-control": "no-store" }).end();
        return;
      }
      chunks.push(part);
    }
    const headers = new Headers();
    for (const key of ["content-type", "stripe-signature"]) {
      const value = incoming.headers[key];
      if (typeof value === "string") {
        headers.set(key, value);
      }
    }
    try {
      const response = await handleStripeCheckoutWebhook(
        new Request(`http://127.0.0.1${path}`, {
          method: "POST",
          headers,
          body: Buffer.concat(chunks),
        }),
      );
      webhookCount++;
      webhookStatus = response.status;
      if (response.status === 204) {
        const delivery = z
          .object({
            data: z.object({
              object: z.object({
                id: z.string().regex(/^cs_(?:test|live)_[A-Za-z0-9]+$/),
                metadata: z.object({ checkoutAttemptId: z.string() }),
              }),
            }),
          })
          .safeParse(JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown);
        if (delivery.success) {
          webhookSessionId = delivery.data.data.object.id;
          webhookCheckoutAttemptId = delivery.data.data.object.metadata.checkoutAttemptId;
        }
      }
      outgoing.writeHead(response.status, { "cache-control": "no-store" }).end();
      process.stdout.write(`stripe_webhook_http=${response.status}\n`);
    } catch {
      outgoing.writeHead(503, { "cache-control": "no-store" }).end();
      process.stdout.write("stripe_webhook_http=503\n");
    }
    return;
  }
  outgoing.writeHead(404, { "cache-control": "no-store" }).end();
}

await new Promise<void>((resolve, reject) => {
  server.once("error", reject);
  server.listen(0, "127.0.0.1", () => resolve());
});
const address = server.address();
if (!address || typeof address === "string") {
  throw new Error("Local webhook host failed to start.");
}
const localOrigin = `http://127.0.0.1:${address.port}`;
process.env.TANCOMMERCE_SITE_ORIGIN = localOrigin;

let cmsStarted = false;
let stripeCli: ReturnType<typeof spawn> | null = null;
try {
  const cli = spawn(
    "stripe",
    [
      "listen",
      "--events",
      "checkout.session.completed",
      "--forward-to",
      `${localOrigin}/api/stripe/webhook`,
    ],
    {
      env: { ...process.env, STRIPE_API_KEY: secretKey },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  stripeCli = cli;
  let cliOutput = "";
  let webhookSecret = "";
  function acceptStripeCliOutput(chunk: Uint8Array) {
    cliOutput = (cliOutput + Buffer.from(chunk).toString("utf8")).slice(-12_000);
    const match = cliOutput.match(/whsec_[A-Za-z0-9]+/);
    if (match) {
      webhookSecret = match[0];
    }
  }
  cli.stdout.on("data", acceptStripeCliOutput);
  cli.stderr.on("data", acceptStripeCliOutput);
  const cliDeadline = Date.now() + 30_000;
  while (!webhookSecret && Date.now() < cliDeadline && cli.exitCode === null) {
    await sleep(100);
  }
  if (!webhookSecret) {
    throw new Error("Stripe CLI did not start. Ensure it is authenticated for this sandbox.");
  }
  process.env.STRIPE_WEBHOOK_SECRET = webhookSecret;

  const marketplace = {
    lockForCheckout: async () => {},
    resolve: async ({ items }: { items: ReadonlyArray<{ variantId: string }> }) => ({
      marketplaceId: scope.marketplace,
      policyRevision: "stripe-sandbox-policy-v1",
      defaultCommissionBps: 1000,
      feeBearer: "platform" as const,
      routing: "payment" as const,
      lines: items.map((item) => {
        const sellerId = variantsToSellers.get(item.variantId);
        if (!sellerId) {
          throw new Error("Unmapped test variant.");
        }
        return { variantId: item.variantId, sellerId };
      }),
      discounts: [],
    }),
  };
  const stripeMarketplace = {
    scope,
    recoveryScheduled: true as const,
    resolveSellerSubjects: async ({ sellerIds }: { sellerIds: ReadonlyArray<string> }) =>
      sellerIds.flatMap((sellerId) => {
        const sellerSubject = sellerSubjects.get(sellerId);
        return sellerSubject ? [{ sellerId, sellerSubject }] : [];
      }),
  };
  createStorefrontCms({
    dataDir,
    dev: true,
    events: { dispatch: "manual" },
    roles: { recovery: [] },
    marketplace,
    stripeMarketplace,
  });
  cmsStarted = true;

  async function bindSellerToStripeRecipient(sellerId: string) {
    const sellerSubject = `test-seller-subject-${randomUUID()}`;
    sellerSubjects.set(sellerId, sellerSubject);
    const identity = {
      scope,
      providerId: "stripe" as const,
      sellerId,
      sellerSubject,
      currency: "USD",
    };
    const challenge = await beginSellerOnboarding({
      ...identity,
      actor: "sandbox-acceptance-runner",
      expiresInMs: 600_000,
    });
    const accountRequestId = randomUUID();
    const sellerIndex = sellers.findIndex((seller) => seller.id === sellerId);
    const recipient = acceptanceRecipients[sellerIndex];
    if (!recipient) {
      throw new Error("The test seller has no preselected Stripe recipient.");
    }
    recipientIds.set(sellerId, recipient.id);
    originalRecipientBindings.set(
      recipient.id,
      recipient.metadata?.tancommerce_onboarding_binding ?? null,
    );
    const binding = stripeRecipientBinding({
      sellerSubject,
      challengeToken: challenge.token,
      accountRequestId,
    });
    const updatedRecipient = await updateStripeRecipientMetadata(recipient, binding);
    if (updatedRecipient.metadata?.tancommerce_onboarding_binding !== binding) {
      throw new Error("Stripe test recipient metadata readback did not match the challenge.");
    }
    accountRequests.set(sellerId, accountRequestId);
    testBindingDigests.set(updatedRecipient.id, binding);
    const associated = await completeSellerOnboarding({
      ...identity,
      token: challenge.token,
      verify: async (input) => {
        const recipientId = recipientIds.get(input.sellerId);
        const requestId = accountRequests.get(input.sellerId);
        return recipientId && requestId
          ? await verifyStripeRecipientOnboardingEvidence({
              scope: input.scope,
              sellerSubject: input.sellerSubject,
              challengeToken: input.token,
              country: "US",
              currency: input.currency,
              recipientId,
              accountRequestId: requestId,
              secretKey,
            })
          : null;
      },
    });
    if (associated.status !== "associated") {
      throw new Error(`Stripe test seller association returned ${associated.status}.`);
    }
    const capability = await refreshStripeMarketplaceSellerCapability({
      scope,
      sellerId,
      sellerSubject,
      currency: "USD",
    });
    if (capability.status !== "capability_active") {
      throw new Error(`Stripe test recipient capability returned ${capability.status}.`);
    }
    process.stdout.write(`stripe_seller_binding=${sellerId}:verified,reused_test_recipient=true\n`);
  }

  for (const seller of sellers) {
    await bindSellerToStripeRecipient(seller.id);
  }

  for (const [index, seller] of sellers.entries()) {
    const productId = `stripe-sandbox-product-${index + 1}`;
    await commitDocument("product", productId, {
      title: `Stripe sandbox test product ${index + 1}`,
      description: "A test-mode item for two-seller marketplace acceptance.",
      published: true,
    });
    await commitDocument("product_variant", seller.variantId, {
      product: productId,
      sku: `STRIPE-SANDBOX-${index + 1}`,
      priceCents: 5000,
      currency: "USD",
      inventory: 1,
      trackInventory: false,
      stockStatus: "in_stock",
      isActive: true,
      published: true,
    });
  }

  const cartRequest = new Request(`${localOrigin}/checkout/cart`, {
    method: "POST",
    headers: { origin: localOrigin },
    body: new URLSearchParams({ variantId: sellers[0].variantId }),
  });
  const cartResponse = await addToCart(cartRequest);
  if (cartResponse.status !== 303) {
    throw new Error("Could not create the Stripe test cart.");
  }
  const cookie = cartResponse.headers.get("set-cookie")?.split(";")[0];
  if (!cookie) {
    throw new Error("Shopper test session was not created.");
  }
  const secondItemResponse = await addToCart(
    new Request(`${localOrigin}/checkout/cart`, {
      method: "POST",
      headers: { origin: localOrigin, cookie },
      body: new URLSearchParams({ variantId: sellers[1].variantId }),
    }),
  );
  if (secondItemResponse.status !== 303) {
    throw new Error("Could not add the second seller item.");
  }
  const checkoutRequest = new Request(`${localOrigin}/checkout`, {
    headers: { origin: localOrigin, cookie },
  });
  const quoteBody = await readCmsPayload(
    await cmsCheckoutRequest(checkoutRequest, "tancommerceGetCheckoutQuote", {}),
  );
  const quoteVersion = quoteBody.result?.version;
  if (typeof quoteVersion !== "string") {
    throw new Error("The test checkout quote is unavailable.");
  }
  const confirmedBody = await readCmsPayload(
    await cmsCheckoutRequest(
      checkoutRequest,
      "tancommerceConfirmCheckout",
      { quoteVersion, requestId: randomUUID() },
      "POST",
    ),
  );
  const checkoutId = confirmedBody.result?.id;
  if (typeof checkoutId !== "string") {
    throw new Error("The two-seller checkout was not confirmed.");
  }
  const startedBody = await readCmsPayload(
    await cmsCheckoutRequest(
      checkoutRequest,
      "tancommerceStartCheckout",
      { checkoutId, customerEmail: "sandbox-buyer@example.com" },
      "POST",
    ),
  );
  const startedUrl = startedBody.result?.url;
  if (
    !startedBody.result?.checkoutId ||
    typeof startedUrl !== "string" ||
    startedBody.result.checkoutId !== checkoutId
  ) {
    throw new Error("Stripe did not return the expected two-seller Checkout Session.");
  }
  checkoutUrl = startedUrl;
  const checkoutStatePath = join(dataDir, "checkout-state.json");
  writeFileSync(
    checkoutStatePath,
    JSON.stringify({ checkoutId, paymentStatus: "pending", amount: 10_000, currency: "USD" }),
    { mode: 0o600 },
  );
  process.stdout.write(`stripe_checkout_ready=true\nstripe_test_buyer_url=${localOrigin}/go\n`);
  process.stdout.write("Complete the hosted Checkout with Stripe test card 4242 4242 4242 4242.\n");

  let orderId: string | null = null;
  const deadline = Date.now() + 10 * 60_000;
  while (Date.now() < deadline) {
    await sleep(2000);
    const body = await readCmsPayload(
      await cmsCheckoutRequest(checkoutRequest, "tancommerceGetCheckoutStatus", { checkoutId }),
    );
    if (body.result?.paymentStatus === "paid" && typeof body.result.orderId === "string") {
      orderId = body.result.orderId;
      break;
    }
  }
  if (!orderId) {
    throw new Error("Stripe test checkout was not confirmed within ten minutes.");
  }
  if (webhookCount < 1 || webhookStatus !== 204) {
    throw new Error("The Stripe-signed checkout event did not settle through the local webhook.");
  }

  if (!webhookSessionId || webhookCheckoutAttemptId !== checkoutId) {
    throw new Error("The signed Stripe event did not match the confirmed checkout.");
  }
  const sessionId = webhookSessionId;
  const payment = z
    .object({
      status: z.string(),
      payment_status: z.string(),
      amount_total: z.number().int(),
      currency: z.string(),
      livemode: z.boolean(),
      payment_intent: z.string(),
    })
    .parse(await stripeRead(`/v1/checkout/sessions/${encodeURIComponent(sessionId)}`));
  if (
    payment.status !== "complete" ||
    payment.payment_status !== "paid" ||
    payment.amount_total !== 10_000 ||
    payment.currency !== "usd" ||
    payment.livemode ||
    typeof payment.payment_intent !== "string"
  ) {
    throw new Error("Stripe Checkout readback did not match the test quote.");
  }
  const intentQuery = new URLSearchParams({ "expand[]": "latest_charge" });
  const intent = z
    .object({
      id: z.string().regex(/^pi_[a-zA-Z0-9_]+$/),
      status: z.string(),
      amount_received: z.number().int(),
      currency: z.string(),
      transfer_group: z.string().nullable(),
      latest_charge: z.union([z.string(), z.object({ id: z.string() })]).nullable(),
    })
    .parse(
      await stripeRead(
        `/v1/payment_intents/${encodeURIComponent(payment.payment_intent)}?${intentQuery.toString()}`,
      ),
    );
  if (
    intent.id !== payment.payment_intent ||
    intent.status !== "succeeded" ||
    intent.amount_received !== 10_000 ||
    intent.currency !== "usd" ||
    !intent.transfer_group
  ) {
    throw new Error("Stripe PaymentIntent readback did not match the marketplace route.");
  }
  const charge =
    typeof intent.latest_charge === "string" ? intent.latest_charge : intent.latest_charge?.id;
  if (!charge) {
    throw new Error("Stripe charge readback is unavailable.");
  }

  const movementResult = await processStripeMarketplaceOrder({
    scope,
    orderId,
    resolveSellerSubject: async ({ sellerId }) => sellerSubjects.get(sellerId) ?? null,
  });
  if (movementResult.status !== "processed" || movementResult.sellers.length !== 2) {
    throw new Error("Stripe did not process two seller movements.");
  }
  const transferQuery = new URLSearchParams({
    transfer_group: intent.transfer_group,
    limit: "100",
  });
  const expectedRecipients = new Set(
    sellers.flatMap((seller) => {
      const recipientId = recipientIds.get(seller.id);
      return recipientId ? [recipientId] : [];
    }),
  );
  let validTransfers = false;
  for (let attempt = 0; attempt < 15; attempt++) {
    const transfers = z
      .object({
        data: z.array(
          z.object({
            source_transaction: z.union([z.string(), z.object({ id: z.string() })]).nullable(),
            destination: z.union([z.string(), z.object({ id: z.string() })]).nullable(),
            currency: z.string(),
            transfer_group: z.string().nullable(),
            amount: z.number().int(),
            amount_reversed: z.number().int(),
            metadata: z.record(z.string(), z.string()),
          }),
        ),
      })
      .parse(await stripeRead(`/v1/transfers?${transferQuery.toString()}`));
    const observed = transfers.data.filter((transfer) => {
      const source =
        typeof transfer.source_transaction === "string"
          ? transfer.source_transaction
          : transfer.source_transaction?.id;
      return source === charge;
    });
    const transferDestinations = observed.map((transfer) =>
      typeof transfer.destination === "string" ? transfer.destination : transfer.destination?.id,
    );
    validTransfers =
      observed.length === 2 &&
      new Set(transferDestinations).size === 2 &&
      observed.every(
        (transfer) =>
          expectedRecipients.has(
            typeof transfer.destination === "string"
              ? transfer.destination
              : (transfer.destination?.id ?? ""),
          ) &&
          transfer.currency === "usd" &&
          transfer.transfer_group === intent.transfer_group &&
          transfer.amount === 4500 &&
          transfer.amount_reversed === 0 &&
          typeof transfer.metadata?.tancommerceMovementId === "string",
      );
    if (attempt === 14 && !validTransfers) {
      process.stdout.write(
        `stripe_transfer_readback=${JSON.stringify({
          listed: transfers.data.length,
          observed: observed.length,
          distinctDestinations: new Set(transferDestinations).size,
          matchingRecipients: transferDestinations.filter((id) => id && expectedRecipients.has(id))
            .length,
          matchingAmounts: observed.filter((transfer) => transfer.amount === 4500).length,
          matchingCurrency: observed.filter((transfer) => transfer.currency === "usd").length,
          matchingGroup: observed.filter(
            (transfer) => transfer.transfer_group === intent.transfer_group,
          ).length,
          movementMetadata: observed.filter(
            (transfer) => typeof transfer.metadata?.tancommerceMovementId === "string",
          ).length,
        })}\n`,
      );
    }
    if (validTransfers) {
      break;
    }
    await sleep(2000);
  }
  if (!validTransfers) {
    throw new Error("Stripe transfer readback did not match the two seller allocations.");
  }

  const refundRequestId = randomUUID();
  const refundSelection =
    refundCase === "partial"
      ? {
          kind: "partial" as const,
          lines: [{ lineId: sellers[0].variantId, quantity: 1 }],
          shipping: 0,
          tax: 0,
        }
      : { kind: "full" as const };
  const expectedRefundAmount = refundCase === "partial" ? 5000 : 10_000;
  const expectedRecoveryCount = refundCase === "partial" ? 1 : 2;
  const refundActor = "sandbox-acceptance-runner";
  const refundPreview = await previewMarketplaceRefund({
    orderId,
    actor: refundActor,
    selection: refundSelection,
  });
  if (
    refundPreview.amount !== expectedRefundAmount ||
    refundPreview.currency !== "USD" ||
    !refundPreview.requiresExposureAcknowledgement ||
    refundPreview.sellerRecovery.length !== expectedRecoveryCount ||
    refundPreview.sellerRecoveryStatus !== "manual_review_required"
  ) {
    throw new Error("The refund preview did not preserve its expected seller recoveries.");
  }
  const reservedRefund = await reserveMarketplaceRefund(
    {
      orderId,
      requestId: refundRequestId,
      actor: refundActor,
      exposureAcknowledged: true,
      selection: refundSelection,
    },
    { expectedReview: refundPreview.reviewToken },
  );
  if (
    reservedRefund.status !== "reserved" ||
    reservedRefund.amount !== expectedRefundAmount ||
    reservedRefund.currency !== "USD"
  ) {
    throw new Error("The marketplace refund was not durably reserved.");
  }
  const refundResult = await processStripeMarketplaceRefund({
    orderId,
    requestId: refundRequestId,
    scope,
  });
  if (
    refundResult.status !== "observed" ||
    refundResult.providerStatus !== "succeeded" ||
    !/^re_[a-zA-Z0-9]+$/.test(refundResult.refundId)
  ) {
    throw new Error("Stripe did not confirm the test refund.");
  }
  const providerRefund = z
    .object({
      id: z.string().regex(/^re_[a-zA-Z0-9]+$/),
      object: z.literal("refund"),
      charge: z.string().regex(/^ch_[a-zA-Z0-9]+$/),
      payment_intent: z.string().regex(/^pi_[a-zA-Z0-9_]+$/),
      amount: z.number().int(),
      currency: z.string(),
      status: z.string(),
      metadata: z.record(z.string(), z.string()),
    })
    .parse(await stripeRead(`/v1/refunds/${encodeURIComponent(refundResult.refundId)}`));
  const refundRequestKey = `refund-${createHash("sha256")
    .update(JSON.stringify([orderId, refundRequestId]))
    .digest("hex")}`;
  if (
    providerRefund.id !== refundResult.refundId ||
    providerRefund.object !== "refund" ||
    providerRefund.charge !== charge ||
    providerRefund.payment_intent !== intent.id ||
    providerRefund.amount !== expectedRefundAmount ||
    providerRefund.currency !== "usd" ||
    providerRefund.status !== "succeeded" ||
    providerRefund.metadata.tancommerceRefundRequest !== refundRequestKey
  ) {
    throw new Error("Stripe refund readback did not match the reserved marketplace refund.");
  }
  const refundStatus = await readMarketplaceRefundStatus({
    orderId,
    requestId: refundRequestId,
    authorize: async () => true,
  });
  if (
    refundStatus.status !== "observed" ||
    refundStatus.amount !== expectedRefundAmount ||
    refundStatus.providerStatus !== "succeeded" ||
    refundStatus.refundId !== refundResult.refundId ||
    refundStatus.sellerRecoveryStatus !== "manual_review_required" ||
    refundStatus.sellerRecovery.length !== expectedRecoveryCount
  ) {
    throw new Error(
      "The durable refund status did not preserve provider and seller recovery state.",
    );
  }

  if (recoveryEnabled) {
    // The first pass may have submitted transfers. Read them back through the
    // marketplace reconciliation boundary before attempting recovery.
    const observedMovements = await processStripeMarketplaceOrder({
      scope,
      orderId,
      resolveSellerSubject: async ({ sellerId }) => sellerSubjects.get(sellerId) ?? null,
    });
    if (observedMovements.status !== "processed") {
      throw new Error("Sandbox seller movements could not be reconciled.");
    }
    const batch = await recordSandboxSellerRecoveryBatch(
      refundStatus.sellerRecovery,
      async (allocation) => {
        const seller = sellers.find((candidate) => candidate.id === allocation.sellerId);
        const movement = observedMovements.sellers.find(
          (entry) => entry.sellerId === allocation.sellerId,
        );
        const recipient = recipientIds.get(allocation.sellerId);
        if (
          !seller ||
          !movement ||
          movement.status !== "observed" ||
          !recipient ||
          !intent.transfer_group ||
          allocation.recovery > 4500
        ) {
          throw new Error("Sandbox seller recovery evidence is incomplete.");
        }
        const proof = await createSandboxSellerRecovery({
          secretKey,
          account: scope.account,
          recipient,
          transfer: movement.transferId,
          charge,
          refund: refundResult.refundId,
          order: orderId,
          request: refundRequestId,
          seller: allocation.sellerId,
          group: intent.transfer_group,
          amount: allocation.recovery,
          transferAmount: 4500,
          currency: "USD",
        });
        const authorize = (input: {
          orderId: string;
          requestId: string;
          sellerId: string;
          refundId: string;
          reversalId: string;
          amount: number;
          currency: string;
        }) =>
          input.orderId === orderId &&
          input.requestId === refundRequestId &&
          input.sellerId === allocation.sellerId &&
          input.refundId === refundResult.refundId &&
          input.reversalId === proof.reversalId &&
          input.amount === allocation.recovery &&
          input.currency === "USD" &&
          proof.binding.length === 64
            ? refundActor
            : null;
        const args = {
          orderId,
          requestId: refundRequestId,
          sellerId: allocation.sellerId,
          reversalId: proof.reversalId,
          scope,
          authorize,
        };
        const recorded = await recordStripeMarketplaceSellerRecovery(args);
        const duplicate = await recordStripeMarketplaceSellerRecovery(args);
        if (
          recorded.status !== "recorded" ||
          recorded.duplicate ||
          duplicate.status !== "recorded" ||
          !duplicate.duplicate
        ) {
          throw new Error("Stripe sandbox seller recovery was not recorded idempotently.");
        }
        return { status: "recorded", duplicate: duplicate.duplicate } as const;
      },
    );
    const finalStatus = await readMarketplaceRefundStatus({
      orderId,
      requestId: refundRequestId,
      authorize: async () => true,
    });
    if (
      batch.sellerCount !== expectedRecoveryCount ||
      batch.amount !== expectedRecoveryCount * 4500 ||
      batch.duplicateCount !== expectedRecoveryCount ||
      finalStatus.sellerRecoveryStatus !== "recorded"
    ) {
      throw new Error("Stripe sandbox seller recovery was not recorded idempotently.");
    }
    process.stdout.write(
      `stripe_seller_recovery=recorded,sellers=${batch.sellerCount},amount=${batch.amount},currency=USD,duplicates=${batch.duplicateCount}\n`,
    );
  }

  for (const recipientId of recipientIds.values()) {
    const recipient = acceptanceRecipients.find((candidate) => candidate.id === recipientId);
    if (!recipient) {
      throw new Error("The Stripe test recipient cleanup target is unavailable.");
    }
    const originalBinding = originalRecipientBindings.get(recipientId) ?? null;
    const restored = await updateStripeRecipientMetadata(recipient, originalBinding);
    if ((restored.metadata?.tancommerce_onboarding_binding ?? null) !== originalBinding) {
      throw new Error("Stripe test recipient metadata restoration could not be verified.");
    }
  }
  recipientIds.clear();
  originalRecipientBindings.clear();

  const dispatch = await runEventDispatch();
  if (dispatch.deadLettered || dispatch.retried) {
    throw new Error("The local CMS event dispatch did not complete cleanly.");
  }
  process.stdout.write(
    `stripe_sandbox_acceptance=passed\nstripe_payment=paid,amount=10000,currency=USD\nstripe_signed_webhook=delivered,http=${webhookStatus}\nstripe_seller_transfers=2,amount_each=4500,currency=USD\nstripe_marketplace_refund=observed,kind=${refundCase},amount=${expectedRefundAmount},currency=USD,provider_status=succeeded,seller_recovery=${recoveryEnabled ? "recorded" : "manual_review_required"},seller_count=${expectedRecoveryCount}\nstripe_local_evidence_dir=${dataDir}\n`,
  );
} finally {
  let recipientRestoreFailed = false;
  for (const recipientId of recipientIds.values()) {
    const recipient = acceptanceRecipients.find((candidate) => candidate.id === recipientId);
    if (!recipient) {
      recipientRestoreFailed = true;
      continue;
    }
    try {
      const originalBinding = originalRecipientBindings.get(recipientId) ?? null;
      await updateStripeRecipientMetadata(recipient, originalBinding);
      const restored = await readStripeRecipient(recipientId);
      if ((restored.metadata?.tancommerce_onboarding_binding ?? null) !== originalBinding) {
        recipientRestoreFailed = true;
      }
    } catch {
      recipientRestoreFailed = true;
    }
  }
  if (stripeCli && stripeCli.exitCode === null && stripeCli.signalCode === null) {
    const child = stripeCli;
    child.kill("SIGTERM");
    await new Promise<void>((resolve) => {
      child.once("exit", () => {
        resolve();
      });
    });
  }
  if (cmsStarted) {
    await closeStore().catch(() => {});
  }
  if (server.listening) {
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    });
  }
  if (recipientRestoreFailed) {
    process.stderr.write("Stripe test recipient metadata restoration could not be verified.\n");
    process.exitCode = 1;
  }
}
