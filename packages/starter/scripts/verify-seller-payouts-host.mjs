import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCmsApiHandler } from "@tanstack/cms-api/http";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { closeStore, commitDocument, systemContext } from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { createTancommerceDefinition, tancommerce } from "tancommerce";

const directory = await mkdtemp(join(tmpdir(), "tancommerce-payout-host-"));
const origin = "https://payout-host.example.test";
const scope = { marketplace: "market-a", account: "acct_platformfixture", environment: "test" };
const hash = (value) => createHash("sha256").update(value).digest("hex");
let authorized = true;
let revokeDuringRead = false;
const requests = [];
const originalFetch = globalThis.fetch;
process.env.STRIPE_SECRET_KEY = "sk_test_fixture";
globalThis.fetch = async (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  if (url.hostname !== "api.stripe.com") {
    return originalFetch(input, init);
  }
  requests.push({ path: url.pathname, account: request.headers.get("stripe-account") });
  if (url.pathname === "/v1/account") {
    return Response.json({ id: scope.account, object: "account" });
  }
  assert.equal(url.pathname, "/v1/payouts");
  assert.equal(request.headers.get("stripe-account"), "acct_sellerfixture");
  if (revokeDuringRead) {
    authorized = false;
  }
  return Response.json({
    object: "list",
    has_more: false,
    data: [
      {
        id: "po_fixture",
        object: "payout",
        amount: 630,
        currency: "usd",
        livemode: false,
        status: "paid",
        method: "standard",
        type: "bank_account",
        created: 1_799_900_000,
        arrival_date: null,
        destination: "ba_private_fixture",
      },
    ],
  });
};

async function payouts(input, cookie) {
  const url = new URL("/api/cms/v1/ops/tancommerceListSellerPayouts", origin);
  url.searchParams.set("input", JSON.stringify(input));
  const response = await createCmsApiHandler()(
    new Request(url, {
      headers: cookie ? { cookie } : {},
    }),
  );
  return { status: response.status, body: await response.json() };
}

try {
  const definition = createTancommerceDefinition({ cart: true });
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    dataDir: directory,
    storage: createPgliteStorage,
    events: { dispatch: "manual" },
    auth: {
      getUser: ({ request }) =>
        request.headers.get("cookie") === "seller=one"
          ? { id: "seller-user", name: "Seller", email: "seller@example.test", role: "editor" }
          : null,
    },
    plugins: [
      tancommerce({
        definition,
        resolveCartOwner: () => null,
        marketplaceSellerView: {
          resolveSellerId: ({ session }) =>
            session.user?.id === "seller-user" ? "seller-a" : null,
          resolvePayoutAccess: ({ sellerId }) =>
            authorized && sellerId === "seller-a"
              ? { scope, sellerSubject: "host-seller", currency: "USD" }
              : null,
          authorize: () => false,
        },
      }),
    ],
  });
  const association = {
    scope,
    providerId: "stripe",
    sellerId: "seller-a",
    subjectHash: hash("host-seller"),
    providerAccountRef: "acct_sellerfixture",
    country: "US",
    currency: "USD",
    proofHash: hash("fixture-proof"),
    checkedAt: Date.now(),
    eligibility: "capability_active",
    capabilityCheckedAt: Date.now(),
    actor: "fixture",
  };
  const sellerKey =
    "seller-" +
    hash(
      JSON.stringify([
        "stripe",
        scope.marketplace,
        scope.account,
        scope.environment,
        "seller-a",
        "USD",
      ]),
    );
  const accountKey =
    "account-" +
    hash(JSON.stringify(["stripe", scope.account, scope.environment, "acct_sellerfixture"]));
  for (const [key, kind] of [
    [sellerKey, "seller"],
    [accountKey, "account"],
  ]) {
    await commitDocument(
      "marketplace_seller_account",
      key,
      {
        association: { ...association, kind },
        published: false,
      },
      { ctx: systemContext("seed payout host fixture") },
    );
  }
  assert.ok([401, 403].includes((await payouts({ limit: 25 })).status));
  assert.equal((await payouts({ sellerId: "seller-b" }, "seller=one")).status, 400);
  assert.equal(requests.length, 0);
  const observed = await payouts({ limit: 25 }, "seller=one");
  assert.equal(observed.status, 200, JSON.stringify(observed.body));
  assert.equal(observed.body.result.status, "observed");
  assert.equal(observed.body.result.payouts[0].payoutId, "po_fixture");
  assert.ok(!JSON.stringify(observed.body).includes("acct_sellerfixture"));
  assert.ok(!JSON.stringify(observed.body).includes("ba_private_fixture"));
  revokeDuringRead = true;
  const revoked = await payouts({ limit: 25 }, "seller=one");
  assert.deepEqual(revoked.body.result, { status: "unavailable" });
  process.stdout.write("Seller payout CMS host verification passed with Stripe fixtures.\n");
} finally {
  globalThis.fetch = originalFetch;
  await closeStore();
  await rm(directory, { recursive: true, force: true });
}
