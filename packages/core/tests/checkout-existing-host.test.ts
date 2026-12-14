import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { promisify } from "node:util";
import { createCmsApiHandler } from "@tanstack/cms-api/http";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { closeStore, commitDocument } from "@tanstack/cms-core/server";
import {
  createPostgresStorage,
  LATEST_POSTGRES_SCHEMA_VERSION,
} from "@tanstack/cms-store-postgres";
import { createPglitePool } from "@tanstack/cms-store-postgres/pglite";
import Stripe from "stripe";
import { expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import { createTancommerceDefinition, tancommerce } from "../src/index.ts";
import { handleStripeCheckoutWebhook } from "../src/stripe-webhook.ts";

it("preserves host data, sessions, routes and both migration histories during checkout", async () => {
  const tableSuffix = randomUUID().replaceAll("-", "").slice(0, 20);
  const hostMigrations = `tancommerce_fixture_host_migrations_${tableSuffix}`;
  const hostSettings = `tancommerce_fixture_host_settings_${tableSuffix}`;
  const pool = createPglitePool();
  const postgresUrl = process.env.TANCOMMERCE_TEST_POSTGRES_URL;
  const sql = async (query: string) => {
    if (postgresUrl) {
      const statement = query.startsWith("SELECT")
        ? `SELECT coalesce(json_agg(row_to_json(t)), '[]'::json)::text FROM (${query}) t`
        : query;
      const { stdout } = await promisify(execFile)("psql", [
        postgresUrl,
        "-X",
        "-q",
        "-t",
        "-A",
        "-v",
        "ON_ERROR_STOP=1",
        "-c",
        statement,
      ]);
      return {
        rows: query.startsWith("SELECT")
          ? z.array(z.record(z.string(), z.json())).parse(JSON.parse(stdout))
          : [],
      };
    }
    const connection = await pool.connect();
    try {
      return await connection.query(query);
    } finally {
      connection.release();
    }
  };
  let origin = "";
  const shop = "host-shopper=verified";
  const staff = "host-staff=verified";
  const hostFetch = globalThis.fetch.bind(globalThis);
  await sql(`CREATE TABLE ${hostMigrations} (version integer primary key)`);
  await sql(`INSERT INTO ${hostMigrations} VALUES (1)`);
  await sql(`CREATE TABLE ${hostSettings} (name text primary key, value text)`);
  await sql(`INSERT INTO ${hostSettings} VALUES ('welcome', 'existing host')`);
  const host = async (request: Request) => {
    const cookie = request.headers.get("cookie");
    if (new URL(request.url).pathname === "/host") {
      const settings = await sql(`SELECT value FROM ${hostSettings} WHERE name = 'welcome'`);
      return Response.json({
        welcome: settings.rows[0]?.value,
        shopper: cookie === shop,
        staff: cookie === staff,
      });
    }
    return createCmsApiHandler()(request);
  };
  const server = createServer((request, response) => {
    void (async () => {
      try {
        const chunks = [];
        for await (const chunk of request) {
          chunks.push(Buffer.from(chunk));
        }
        const body = Buffer.concat(chunks);
        const result = await host(
          new Request(origin + request.url, {
            method: request.method,
            headers: new Headers(
              Object.entries(request.headers).flatMap(([name, value]) =>
                value === undefined
                  ? []
                  : [[name, Array.isArray(value) ? value.join(", ") : value]],
              ),
            ),
            body: body.length ? body : undefined,
          }),
        );
        response.writeHead(result.status, Object.fromEntries(result.headers));
        response.end(Buffer.from(await result.arrayBuffer()));
      } catch {
        response.writeHead(500).end();
      }
    })();
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Host did not start");
  }
  origin = `http://127.0.0.1:${address.port}`;
  const readHost = async (cookie: string) =>
    (await hostFetch(origin + "/host", { headers: { cookie } })).json();
  const before = await Promise.all([readHost(shop), readHost(staff)]);
  const storage = createPostgresStorage(
    postgresUrl
      ? { connectionString: postgresUrl, prefix: `hostcms_${tableSuffix}_` }
      : { pool, prefix: `hostcms_${tableSuffix}_`, acquisitionTimeoutMs: 30_000 },
  );
  await storage.migrateTo(LATEST_POSTGRES_SCHEMA_VERSION - 1);
  const initial = await storage.schemaStatus();
  expect(initial.current).toBe(LATEST_POSTGRES_SCHEMA_VERSION - 1);
  const plugin = createTancommerceDefinition({ cart: true });
  defineCms(defineCmsDefinition({ collections: [], plugins: [plugin] }), {
    blockTypes: [],
    storage,
    events: { dispatch: "manual" },
    plugins: [
      tancommerce({
        definition: plugin,
        resolveCartOwner: (request) =>
          request.headers.get("cookie") === shop ? "host-shopper" : null,
        stripeCheckout: {
          successUrl: "https://host.example.test/checkout/result",
          cancelUrl: "https://host.example.test/checkout",
        },
      }),
    ],
    auth: {
      getUser: ({ request }) =>
        request?.headers.get("cookie") === staff
          ? { id: "host-admin", name: "Host", email: "host@example.test", role: "admin" }
          : null,
    },
  });
  try {
    const init = vi
      .spyOn(storage, "init")
      .mockRejectedValueOnce(new Error("forced precommit schema migration failure"));
    await expect(
      commitDocument("product", "host-product", { title: "Host product", published: true }),
    ).rejects.toThrow("forced precommit schema migration failure");
    expect((await storage.schemaStatus()).current).toBe(LATEST_POSTGRES_SCHEMA_VERSION - 1);
    expect((await sql(`SELECT version FROM ${hostMigrations} ORDER BY version`)).rows).toEqual([
      { version: 1 },
    ]);
    expect((await sql(`SELECT value FROM ${hostSettings} WHERE name = 'welcome'`)).rows).toEqual([
      { value: "existing host" },
    ]);
    init.mockRestore();

    await commitDocument("product", "host-product", { title: "Host product", published: true });
    expect((await storage.schemaStatus()).current).toBe(LATEST_POSTGRES_SCHEMA_VERSION);
    await sql(`INSERT INTO ${hostMigrations} VALUES (2)`);
    await sql(`INSERT INTO ${hostSettings} VALUES ('after', 'host migration')`);
    expect(await Promise.all([readHost(shop), readHost(staff)])).toEqual(before);
    expect((await sql(`SELECT version FROM ${hostMigrations} ORDER BY version`)).rows).toEqual([
      { version: 1 },
      { version: 2 },
    ]);
    expect((await sql(`SELECT value FROM ${hostSettings} WHERE name = 'after'`)).rows).toEqual([
      { value: "host migration" },
    ]);
    await commitDocument("product_variant", "host-variant", {
      product: "host-product",
      sku: "HOST",
      priceCents: 1000,
      currency: "USD",
      inventory: 1,
      published: true,
    });
    const call = (name: string, input: Record<string, string | number>, method: "GET" | "POST") => {
      const url = new URL("/api/cms/v1/ops/" + name, origin);
      const headers = { cookie: shop, origin, "content-type": "application/json" };
      if (method === "GET") {
        url.searchParams.set("input", JSON.stringify(input));
        return hostFetch(url, { method, headers });
      }
      return hostFetch(url, { method: "POST", headers, body: JSON.stringify(input) });
    };
    expect(
      (await call("tancommerceSetCartItem", { variantId: "host-variant", quantity: 1 }, "POST"))
        .status,
    ).toBe(200);
    const review = z
      .object({ result: z.object({ version: z.string() }) })
      .parse(await (await call("tancommerceGetCheckoutQuote", {}, "GET")).json());
    const confirmation = await call(
      "tancommerceConfirmCheckout",
      { quoteVersion: review.result.version, requestId: randomUUID() },
      "POST",
    );
    expect(confirmation.status).toBe(200);
    const confirmed = z
      .object({ result: z.object({ id: z.string() }) })
      .parse(await confirmation.json()).result;

    // Simulate an existing host whose Stripe checkout predates the scoped identity columns.
    // Starting once saves the legacy Stripe fields; after clearing only the new columns, the
    // post-cutover retry must retrieve that exact Session and backfill identity without creating
    // a replacement checkout.
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_host_migration");
    const stripeSessions = new Map<
      string,
      {
        id: string;
        object: "checkout.session";
        mode: string | null;
        status: "open";
        livemode: false;
        expires_at: number;
        amount_total: number;
        currency: string | null;
        metadata: { checkoutAttemptId: string | null };
        payment_method_types: Array<string>;
        payment_status: "paid" | "unpaid";
        payment_intent: string | null;
        url: string;
      }
    >();
    const stripeCreates: Array<string> = [];
    const stripeRequests: Array<string> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: URL | Request | string, init?: RequestInit) => {
        const request = new Request(input, init);
        const url = new URL(request.url);
        stripeRequests.push(`${request.method} ${url.pathname}`);
        if (request.method === "GET" && url.pathname === "/v1/account") {
          return Response.json({ id: "acct_hostmigration", object: "account" });
        }
        if (request.method === "POST" && url.pathname === "/v1/checkout/sessions") {
          const key = request.headers.get("idempotency-key");
          if (!key) {
            return Response.json(
              { error: { message: "Missing idempotency key" } },
              { status: 400 },
            );
          }
          stripeCreates.push(key);
          const form = new URLSearchParams(await request.text());
          const session = {
            id: "cs_test_hostmigration",
            object: "checkout.session" as const,
            mode: form.get("mode"),
            status: "open" as const,
            livemode: false as const,
            expires_at: Number(form.get("expires_at")),
            amount_total: Number(form.get("line_items[0][price_data][unit_amount]")),
            currency: form.get("line_items[0][price_data][currency]"),
            metadata: { checkoutAttemptId: form.get("metadata[checkoutAttemptId]") },
            payment_method_types: ["card"],
            payment_status: "unpaid" as const,
            payment_intent: null,
            url: "https://checkout.stripe.com/c/pay/cs_test_hostmigration",
          };
          stripeSessions.set(session.id, session);
          return Response.json(session);
        }
        if (
          request.method === "GET" &&
          url.pathname === "/v1/checkout/sessions/cs_test_hostmigration"
        ) {
          const session = stripeSessions.get("cs_test_hostmigration");
          return session
            ? Response.json(session)
            : Response.json({ error: { message: "Session missing" } }, { status: 404 });
        }
        if (request.method === "GET" && url.pathname === "/v1/payment_intents/pi_hostmigration") {
          const session = stripeSessions.get("cs_test_hostmigration");
          return session?.payment_status === "paid"
            ? Response.json({
                id: "pi_hostmigration",
                object: "payment_intent",
                livemode: false,
                status: "succeeded",
                amount_received: session.amount_total,
                currency: session.currency,
                transfer_group: null,
              })
            : Response.json({ error: { message: "Payment missing" } }, { status: 404 });
        }
        return Response.json({ error: { message: "Unexpected Stripe request" } }, { status: 404 });
      }),
    );
    const startStripe = () =>
      call("tancommerceStartCheckout", { checkoutId: confirmed.id }, "POST");
    const firstStripeStart = await startStripe();
    expect(
      firstStripeStart.status,
      `${await firstStripeStart.clone().text()} (${stripeRequests.join(", ")})`,
    ).toBe(200);
    expect(await firstStripeStart.json()).toMatchObject({
      result: {
        checkoutId: confirmed.id,
        url: "https://checkout.stripe.com/c/pay/cs_test_hostmigration",
      },
    });
    const stripeAttempt = await storage.getDocument("checkout_attempt", confirmed.id);
    if (!stripeAttempt) {
      throw new Error("The host checkout attempt was not persisted");
    }
    await commitDocument("checkout_attempt", confirmed.id, {
      ...stripeAttempt.doc,
      providerIdentity: null,
      providerReferenceKey: "",
      providerSessionKey: "",
    });
    const recoveredStripeStart = await startStripe();
    expect(recoveredStripeStart.status).toBe(200);
    expect(await recoveredStripeStart.json()).toMatchObject({
      result: {
        checkoutId: confirmed.id,
        url: "https://checkout.stripe.com/c/pay/cs_test_hostmigration",
      },
    });
    expect(stripeCreates).toEqual([`tancommerce-${confirmed.id}`]);
    expect((await storage.getDocument("checkout_attempt", confirmed.id))?.doc).toMatchObject({
      stripeSessionId: "cs_test_hostmigration",
      providerIdentity: {
        provider: "stripe",
        account: "acct_hostmigration",
        environment: "test",
        reference: `tancommerce-${confirmed.id}`,
        session: "cs_test_hostmigration",
      },
    });
    const settledSession = stripeSessions.get("cs_test_hostmigration");
    if (!settledSession) {
      throw new Error("The resumed Stripe Session was not retained");
    }
    settledSession.payment_status = "paid";
    settledSession.payment_intent = "pi_hostmigration";
    stripeSessions.set(settledSession.id, settledSession);
    const eventPayload = JSON.stringify({
      id: "evt_hostmigration",
      type: "checkout.session.completed",
      livemode: false,
      data: { object: settledSession },
    });
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_host_migration");
    const signature = Stripe.webhooks.generateTestHeaderString({
      payload: eventPayload,
      secret: "whsec_host_migration",
    });
    const signedWebhook = () =>
      new Request(`${origin}/api/stripe/webhook`, {
        method: "POST",
        body: eventPayload,
        headers: { "stripe-signature": signature },
      });
    const settlement = await handleStripeCheckoutWebhook(signedWebhook());
    const replay = await handleStripeCheckoutWebhook(signedWebhook());
    expect([settlement.status, replay.status]).toEqual([204, 204]);
    expect((await storage.getDocument("order", confirmed.id))?.doc).toMatchObject({
      paymentStatus: "paid",
      stripePaymentIntentId: "pi_hostmigration",
      amount: 1000,
    });
    expect((await storage.getDocument("product_variant", "host-variant"))?.doc.inventory).toBe(0);
    expect((await storage.queryDocuments({ collections: ["order"] })).items).toHaveLength(1);
    const genericReadUrl = new URL("/api/cms/v1/ops/get", origin);
    genericReadUrl.searchParams.set(
      "input",
      JSON.stringify({ collection: "checkout_attempt", id: confirmed.id }),
    );
    for (const cookie of [shop, staff]) {
      const genericRead = await hostFetch(genericReadUrl, { headers: { cookie } });
      expect(genericRead.status).toBe(200);
      expect(await genericRead.json()).toMatchObject({ result: null });
    }
    const staffUrl = new URL("/api/cms/v1/ops/tancommerceListCheckoutRecovery", origin);
    staffUrl.searchParams.set("input", JSON.stringify({ kind: "payment" }));
    const staffResponse = await hostFetch(staffUrl, { headers: { cookie: staff } });
    expect(staffResponse.status).toBe(200);
    expect(await staffResponse.json()).toMatchObject({
      result: {
        items: [
          {
            checkoutId: confirmed.id,
            processingState: "processed",
            stripeSessionId: "cs_test_hostmigration",
            stripePaymentIntentId: "pi_hostmigration",
          },
        ],
      },
    });
    expect(await Promise.all([readHost(shop), readHost(staff)])).toEqual(before);
    expect((await sql(`SELECT version FROM ${hostMigrations} ORDER BY version`)).rows).toHaveLength(
      2,
    );
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await closeStore();
    await pool.end();
    if (postgresUrl) {
      await Promise.all([
        sql(`DROP TABLE IF EXISTS ${hostSettings}`),
        sql(`DROP TABLE IF EXISTS ${hostMigrations}`),
      ]);
    }
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) {
          reject(error);
        } else {
          resolve();
        }
      });
    });
  }
}, 30_000);
