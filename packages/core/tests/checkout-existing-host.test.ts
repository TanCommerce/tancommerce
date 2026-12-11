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
import { expect, it } from "vite-plus/test";
import { z } from "zod";
import { createTancommerceDefinition, tancommerce } from "../src/index.ts";

it("preserves host data, sessions, routes and both migration histories during checkout", async () => {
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
  await sql("CREATE TABLE host_migrations (version integer primary key)");
  await sql("INSERT INTO host_migrations VALUES (1)");
  await sql("CREATE TABLE host_settings (name text primary key, value text)");
  await sql("INSERT INTO host_settings VALUES ('welcome', 'existing host')");
  const host = async (request: Request) => {
    const cookie = request.headers.get("cookie");
    if (new URL(request.url).pathname === "/host") {
      const settings = await sql("SELECT value FROM host_settings WHERE name = 'welcome'");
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
    (await fetch(origin + "/host", { headers: { cookie } })).json();
  const before = await Promise.all([readHost(shop), readHost(staff)]);
  const storage = createPostgresStorage(
    postgresUrl
      ? { connectionString: postgresUrl, prefix: "hostcms_" }
      : { pool, prefix: "hostcms_", acquisitionTimeoutMs: 30_000 },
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
    await commitDocument("product", "host-product", { title: "Host product", published: true });
    expect((await storage.schemaStatus()).current).toBe(LATEST_POSTGRES_SCHEMA_VERSION);
    await sql("INSERT INTO host_migrations VALUES (2)");
    await sql("INSERT INTO host_settings VALUES ('after', 'host migration')");
    expect(await Promise.all([readHost(shop), readHost(staff)])).toEqual(before);
    expect((await sql("SELECT version FROM host_migrations ORDER BY version")).rows).toEqual([
      { version: 1 },
      { version: 2 },
    ]);
    expect((await sql("SELECT value FROM host_settings WHERE name = 'after'")).rows).toEqual([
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
        return fetch(url, { method, headers });
      }
      return fetch(url, { method: "POST", headers, body: JSON.stringify(input) });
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
    const staffUrl = new URL("/api/cms/v1/ops/tancommerceListCheckoutRecovery", origin);
    staffUrl.searchParams.set("input", JSON.stringify({ kind: "payment" }));
    const staffResponse = await fetch(staffUrl, { headers: { cookie: staff } });
    expect(staffResponse.status).toBe(200);
    expect(await staffResponse.json()).toMatchObject({ result: { items: [] } });
    expect(await Promise.all([readHost(shop), readHost(staff)])).toEqual(before);
    expect((await sql("SELECT version FROM host_migrations ORDER BY version")).rows).toHaveLength(
      2,
    );
  } finally {
    await closeStore();
    await pool.end();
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
