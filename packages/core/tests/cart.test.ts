import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCmsApiHandler } from "@tanstack/cms-api/http";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import {
  closeStore,
  commitDocument,
  getAs,
  getStorage,
  listAs,
  listPending,
  systemContext,
} from "@tanstack/cms-core/server";
import { createPostgresStorage } from "@tanstack/cms-store-postgres";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import { createTancommerceDefinition, tancommerce } from "../src/index.ts";

const owner = randomUUID();
const otherShopper = randomUUID();
const guest = randomUUID();
const staff = randomUUID();
const sessions = new Map<string, string>([
  [owner, "shopper:first"],
  [otherShopper, "shopper:second"],
  [guest, "guest:first"],
]);
const origin = "https://store.example.test";
const context = systemContext("inspect the persisted cart in the integration test");
const variant = {
  product: "mug",
  currency: "USD",
  priceCents: 2300,
  inventory: 4,
  isActive: true,
  published: true,
};
let dataDir: string | undefined;

function session(request?: Request) {
  return request?.headers.get("cookie")?.match(/^test-session=([\w-]+)$/)?.[1];
}

function op(
  name: string,
  args: {
    token?: string;
    input?: object;
    method?: "GET" | "POST";
    mode?: "live" | "edit";
    requestOrigin?: string;
  } = {},
) {
  const { token, input, method = "GET", mode, requestOrigin = origin } = args;
  const url = new URL(`/api/cms/v1/ops/${name}`, origin);
  const headers = new Headers();
  if (token) {
    headers.set("cookie", `test-session=${token}`);
  }
  if (mode) {
    headers.set("x-cms-read-mode", mode);
  }
  if (method === "POST") {
    headers.set("origin", requestOrigin);
    headers.set("content-type", "application/json");
  } else if (input) {
    url.searchParams.set("input", JSON.stringify(input));
  }
  return createCmsApiHandler()(
    new Request(url, {
      method,
      headers,
      body: method === "POST" ? JSON.stringify(input ?? {}) : undefined,
    }),
  );
}

function setItem(token: string | undefined, variantId: string, quantity: number) {
  return op("tancommerceSetCartItem", { token, method: "POST", input: { variantId, quantity } });
}

const quoteVersionSchema = z.object({ result: z.object({ version: z.hash("sha256") }) });
const confirmedCheckoutSchema = z.object({
  result: z.object({ id: z.string(), expiresAt: z.iso.datetime() }),
});

function quoteVersion(body: unknown) {
  return quoteVersionSchema.parse(body).result.version;
}

async function getQuoteVersion(token: string) {
  const response = await op("tancommerceGetCheckoutQuote", { token });
  expect(response.status).toBe(200);
  return quoteVersion(await response.json());
}

function confirm(token: string | undefined, version: string, requestId: string) {
  return op("tancommerceConfirmCheckout", {
    token,
    method: "POST",
    input: { quoteVersion: version, requestId },
  });
}

function writeVariant(id: string, overrides: Partial<typeof variant> = {}) {
  return commitDocument("product_variant", id, { ...variant, sku: id.toUpperCase(), ...overrides });
}

beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "tancommerce-cart-test-"));
  const plugin = createTancommerceDefinition({ cart: true });
  defineCms(defineCmsDefinition({ collections: [], plugins: [plugin] }), {
    blockTypes: [],
    plugins: [
      tancommerce({
        definition: plugin,
        resolveCartOwner(request) {
          return sessions.get(session(request) ?? "") ?? null;
        },
      }),
    ],
    storage: process.env.TANCOMMERCE_TEST_POSTGRES_URL
      ? createPostgresStorage({
          connectionString: process.env.TANCOMMERCE_TEST_POSTGRES_URL,
          prefix: `tc_${randomUUID().replaceAll("-", "").slice(0, 16)}_`,
        })
      : createPgliteStorage,
    dataDir,
    auth: {
      getUser: ({ request }) =>
        session(request) === staff
          ? { id: "staff", name: "Editor", email: "editor@example.test", role: "admin" }
          : null,
    },
  });
  await commitDocument("product", "mug", { title: "Mug", published: true });
  await commitDocument("product", "draft-mug", { title: "Draft mug", published: false });
  await writeVariant("sand");
  await writeVariant("slate");
  await writeVariant("eur", { currency: "EUR" });
  await writeVariant("draft", { published: false });
  await writeVariant("draft-parent", { product: "draft-mug" });
});

afterEach(async () => {
  await closeStore();
  if (dataDir) {
    await rm(dataDir, { recursive: true, force: true });
  }
});

it("keeps real cart records private across shopper, guest, staff, and anonymous CMS requests", async () => {
  const added = await setItem(owner, "sand", 2);
  const ownerCart = {
    result: {
      currency: "USD",
      items: [
        { variantId: "sand", productId: "mug", quantity: 2, unitAmount: 2300, currency: "USD" },
      ],
    },
  };
  expect(added.status).toBe(200);
  expect(await added.json()).toEqual(ownerCart);
  const saved = await op("tancommerceGetCart", { token: owner });
  expect(await saved.json()).toEqual(ownerCart);
  expect(saved.headers.get("cache-control")).toContain("no-store");

  const stored = await listAs(context, { collection: "cart", populate: false });
  expect(stored.items).toHaveLength(1);
  const id = stored.items[0].id;
  expect(stored.items[0]?.doc).toMatchObject({ published: false, items: ownerCart.result.items });
  expect(await listPending()).toHaveLength(0);

  for (const token of [otherShopper, undefined, owner, staff]) {
    const found = await op("get", { token, mode: "edit", input: { collection: "cart", id } });
    expect(found.status).toBe(200);
    expect(await found.json()).toEqual({ result: null });
    const listed = await op("list", { token, mode: "edit", input: { collection: "cart" } });
    expect(listed.status).toBe(200);
    expect(await listed.json()).toMatchObject({ result: { items: [], total: 0 } });

    const rawSave = await op("save", {
      token,
      method: "POST",
      input: {
        collection: "cart",
        id,
        doc: { items: [], published: true },
        publish: true,
      },
    });
    expect(rawSave.status).toBe(token === staff ? 403 : 401);
  }

  const other = await op("tancommerceGetCart", { token: otherShopper });
  expect(await other.json()).toEqual({ result: { items: [], currency: null } });
  const impersonation = await op("tancommerceSetCartItem", {
    token: otherShopper,
    method: "POST",
    input: {
      cartId: id,
      ownerId: "shopper:first",
      variantId: "sand",
      quantity: 1,
      unitAmount: 1,
    },
  });
  expect(impersonation.status).toBe(400);
  expect((await setItem(otherShopper, "slate", 1)).status).toBe(200);
  expect((await setItem(guest, "sand", 1)).status).toBe(200);
  const guestCart = await op("tancommerceGetCart", { token: guest });
  expect(await guestCart.json()).toMatchObject({
    result: { items: [{ variantId: "sand", quantity: 1 }] },
  });

  for (const token of [undefined, randomUUID(), staff]) {
    expect((await op("tancommerceGetCart", { token })).status).toBe(401);
    expect((await setItem(token, "sand", 1)).status).toBe(401);
  }
  const readAgain = await op("tancommerceGetCart", { token: owner });
  expect(await readAgain.json()).toEqual(ownerCart);
  expect((await getAs(context, { collection: "cart", id, staged: false }))?.doc).toMatchObject({
    published: false,
    _revision: 1,
  });
  await expect(commitDocument("cart", id, { published: true, items: [] })).rejects.toThrow(
    "must remain unpublished",
  );
}, 20_000);

it("validates the catalog and applies concurrent quantity updates without losing an item", async () => {
  const crossOrigin = await op("tancommerceSetCartItem", {
    token: owner,
    method: "POST",
    requestOrigin: "https://another.example.test",
    input: { variantId: "sand", quantity: 1 },
  });
  expect(crossOrigin.status).toBe(403);
  expect((await setItem(owner, "sand", 5)).status).toBe(409);
  expect((await setItem(owner, "sand", -1)).status).toBe(400);
  expect((await setItem(owner, "draft", 1)).status).toBe(404);
  expect((await setItem(owner, "draft-parent", 1)).status).toBe(404);

  const writes = await Promise.all([setItem(owner, "sand", 1), setItem(owner, "slate", 2)]);
  expect(writes.map(({ status }) => status)).toEqual([200, 200]);
  expect((await setItem(owner, "eur", 1)).status).toBe(409);
  const result = await op("tancommerceGetCart", { token: owner });
  expect(await result.json()).toMatchObject({
    result: {
      items: expect.arrayContaining([
        expect.objectContaining({ variantId: "sand", quantity: 1 }),
        expect.objectContaining({ variantId: "slate", quantity: 2 }),
      ]),
    },
  });

  await writeVariant("sand", { published: false });
  expect((await setItem(owner, "sand", 0)).status).toBe(200);
  const empty = await setItem(owner, "slate", 0);
  expect(await empty.json()).toEqual({ result: { items: [], currency: null } });
}, 20_000);

it("quotes current catalog prices for the verified shopper without changing their cart", async () => {
  expect((await setItem(owner, "sand", 2)).status).toBe(200);
  expect((await setItem(owner, "slate", 1)).status).toBe(200);

  const quote = (token: string) => op("tancommerceGetCheckoutQuote", { token });
  const original = await (await quote(owner)).json();
  const cart = await (await op("tancommerceGetCart", { token: owner })).json();
  await writeVariant("sand", { priceCents: 3100 });

  const updated = await quote(owner);
  expect(updated.status).toBe(200);
  expect(updated.headers.get("cache-control")).toContain("no-store");
  const body = await updated.json();
  expect(body).toEqual({
    result: {
      version: expect.any(String),
      currency: "USD",
      items: [
        {
          variantId: "sand",
          productId: "mug",
          quantity: 2,
          unitAmount: 3100,
          currency: "USD",
          lineSubtotal: 6200,
        },
        {
          variantId: "slate",
          productId: "mug",
          quantity: 1,
          unitAmount: 2300,
          currency: "USD",
          lineSubtotal: 2300,
        },
      ],
      subtotal: 8500,
      priceChanges: [
        {
          variantId: "sand",
          previous: { unitAmount: 2300, currency: "USD" },
          current: { unitAmount: 3100, currency: "USD" },
        },
      ],
    },
  });
  expect(quoteVersion(body)).not.toBe(quoteVersion(original));
  expect(await (await quote(owner)).json()).toEqual(body);
  expect(await (await op("tancommerceGetCart", { token: owner })).json()).toEqual(cart);

  expect((await quote(otherShopper)).status).toBe(409);
  expect((await setItem(otherShopper, "sand", 2)).status).toBe(200);
  expect((await setItem(otherShopper, "slate", 1)).status).toBe(200);
  const other = await (await quote(otherShopper)).json();
  expect(other).toMatchObject({ result: { subtotal: 8500, priceChanges: [] } });
  expect(quoteVersion(other)).not.toBe(quoteVersion(body));

  for (const token of [undefined, staff]) {
    expect((await op("tancommerceGetCheckoutQuote", { token })).status).toBe(401);
  }
  const tampered = await op("tancommerceGetCheckoutQuote", {
    token: otherShopper,
    input: { ownerId: "shopper:first", subtotal: 1, currency: "EUR" },
  });
  expect(tampered.status).toBe(400);

  expect((await setItem(owner, "sand", 1)).status).toBe(200);
  const changedCart = await (await quote(owner)).json();
  expect(quoteVersion(changedCart)).not.toBe(quoteVersion(body));
  expect(changedCart).toMatchObject({ result: { subtotal: 5400 } });
}, 20_000);

it("refuses to quote withdrawn catalog items, depleted stock or incompatible amounts", async () => {
  expect((await setItem(owner, "sand", 2)).status).toBe(200);
  expect((await setItem(owner, "slate", 1)).status).toBe(200);
  const quote = () => op("tancommerceGetCheckoutQuote", { token: owner });

  await writeVariant("sand", { currency: "EUR" });
  expect((await quote()).status).toBe(409);
  await writeVariant("slate", { currency: "EUR" });
  const repriced = await quote();
  expect(repriced.status).toBe(200);
  expect(await repriced.json()).toMatchObject({
    result: {
      currency: "EUR",
      subtotal: 6900,
      priceChanges: [
        {
          variantId: "sand",
          previous: { currency: "USD", unitAmount: 2300 },
          current: { currency: "EUR", unitAmount: 2300 },
        },
        {
          variantId: "slate",
          previous: { currency: "USD", unitAmount: 2300 },
          current: { currency: "EUR", unitAmount: 2300 },
        },
      ],
    },
  });
  await writeVariant("sand", { currency: "EUR", inventory: 1 });
  expect((await quote()).status).toBe(409);
  await writeVariant("sand", { currency: "EUR", priceCents: Number.MAX_SAFE_INTEGER });
  expect((await quote()).status).toBe(409);
  await writeVariant("sand", { currency: "EUR", isActive: false });
  expect((await quote()).status).toBe(404);
  await writeVariant("sand", { currency: "EUR" });
  await commitDocument("product", "mug", { title: "Mug", published: false });
  expect((await quote()).status).toBe(404);
}, 20_000);

it("requires a fresh quote after catalog or cart changes and stores the accepted prices privately", async () => {
  expect((await setItem(owner, "sand", 1)).status).toBe(200);
  const oldPrice = await getQuoteVersion(owner);
  const overwritePrice = await op("save", {
    token: owner,
    method: "POST",
    input: {
      collection: "product_variant",
      id: "sand",
      doc: { ...variant, sku: "SAND", priceCents: 1 },
      publish: true,
    },
  });
  expect(overwritePrice.status).toBe(401);
  expect(
    (await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.priceCents,
  ).toBe(2300);
  await writeVariant("sand", { priceCents: 3100 });

  const requestId = randomUUID();
  const stalePrice = await confirm(owner, oldPrice, requestId);
  expect(stalePrice.status).toBe(409);
  expect(await stalePrice.json()).toMatchObject({
    error: { details: { reason: "QUOTE_CHANGED" } },
  });
  const oldQuantity = await getQuoteVersion(owner);
  expect((await setItem(owner, "sand", 2)).status).toBe(200);
  const staleQuantity = await confirm(owner, oldQuantity, requestId);
  expect(staleQuantity.status).toBe(409);
  expect(await staleQuantity.json()).toMatchObject({
    error: { details: { reason: "QUOTE_CHANGED" } },
  });
  expect((await listAs(context, { collection: "checkout_attempt" })).items).toHaveLength(0);

  const version = await getQuoteVersion(owner);
  const tampered = await op("tancommerceConfirmCheckout", {
    token: owner,
    method: "POST",
    input: { quoteVersion: version, requestId, subtotal: 1 },
  });
  expect(tampered.status).toBe(400);
  expect((await confirm(undefined, version, requestId)).status).toBe(401);
  expect((await setItem(otherShopper, "sand", 2)).status).toBe(200);
  expect((await confirm(otherShopper, version, requestId)).status).toBe(409);

  const [accepted, retry] = await Promise.all([
    confirm(owner, version, requestId),
    confirm(owner, version, requestId),
  ]);
  expect(accepted.status).toBe(200);
  expect(retry.status).toBe(200);
  const body = await accepted.json();
  expect(body).toMatchObject({
    result: { status: "reserved", quoteVersion: version, currency: "USD", subtotal: 6200 },
  });
  expect(await retry.json()).toEqual(body);
  const { id } = confirmedCheckoutSchema.parse(body).result;
  const stored = await listAs(context, { collection: "checkout_attempt" });
  expect(stored.items).toHaveLength(1);
  expect(stored.items[0]).toMatchObject({
    id,
    doc: {
      published: false,
      quote: {
        version,
        items: [{ variantId: "sand", quantity: 2, unitAmount: 3100, lineSubtotal: 6200 }],
      },
    },
  });
  expect(await listPending()).toHaveLength(0);

  await writeVariant("sand", { priceCents: 3800 });
  expect(await (await confirm(owner, version, requestId)).json()).toEqual(body);
  const changed = await getQuoteVersion(owner);
  const reusedId = await confirm(owner, changed, requestId);
  expect(reusedId.status).toBe(409);
  expect(await reusedId.json()).toMatchObject({
    error: { details: { reason: "REQUEST_ID_REUSED" } },
  });
  const existingHold = await confirm(owner, changed, randomUUID());
  expect(existingHold.status).toBe(409);
  expect(await existingHold.json()).toMatchObject({
    error: { details: { reason: "CART_ALREADY_RESERVED" } },
  });

  for (const token of [undefined, otherShopper, staff]) {
    const direct = await op("get", { token, input: { collection: "checkout_attempt", id } });
    expect(await direct.json()).toEqual({ result: null });
    const listed = await op("list", { token, input: { collection: "checkout_attempt" } });
    expect(await listed.json()).toMatchObject({ result: { items: [], total: 0 } });
  }
  await expect(commitDocument("checkout_attempt", id, { published: true })).rejects.toThrow(
    "must remain unpublished",
  );
}, 20_000);

it("reserves the last unit once and frees it on expiration without changing catalog inventory", async () => {
  await writeVariant("sand", { inventory: 1 });
  expect((await setItem(owner, "sand", 1)).status).toBe(200);
  expect((await setItem(otherShopper, "sand", 1)).status).toBe(200);
  const shoppers = await Promise.all(
    [owner, otherShopper].map(async (token) => ({
      token,
      version: await getQuoteVersion(token),
      requestId: randomUUID(),
    })),
  );
  const responses = await Promise.all(
    shoppers.map(({ token, version, requestId }) => confirm(token, version, requestId)),
  );
  expect(responses.map(({ status }) => status).sort((a, b) => a - b)).toEqual([200, 409]);
  const winnerIndex = responses.findIndex(({ status }) => status === 200);
  const winner = shoppers[winnerIndex];
  const loser = shoppers[1 - winnerIndex];
  const { id, expiresAt } = confirmedCheckoutSchema.parse(
    await responses[winnerIndex].json(),
  ).result;
  expect(await responses[1 - winnerIndex].json()).toMatchObject({
    error: { details: { reason: "STOCK_UNAVAILABLE" } },
  });
  expect((await listAs(context, { collection: "checkout_attempt" })).items).toHaveLength(1);

  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse(expiresAt));
  try {
    const expired = await confirm(winner.token, winner.version, winner.requestId);
    expect(expired.status).toBe(409);
    expect(await expired.json()).toMatchObject({
      error: { details: { reason: "RESERVATION_EXPIRED" } },
    });
    const next = await confirm(loser.token, loser.version, loser.requestId);
    expect(next.status).toBe(200);
    expect(confirmedCheckoutSchema.parse(await next.json()).result.id).not.toBe(id);
  } finally {
    clock.mockRestore();
  }
  const catalog = await getAs(context, { collection: "product_variant", id: "sand" });
  expect(catalog?.doc.inventory).toBe(1);
  expect((await listAs(context, { collection: "checkout_attempt" })).items).toHaveLength(2);
}, 20_000);

it("rolls back a confirmed hold if the surrounding storage transaction fails", async () => {
  await setItem(owner, "slate", 1);
  const version = await getQuoteVersion(owner);
  const requestId = randomUUID();
  const storage = await getStorage();
  await expect(
    storage.transaction(async () => {
      expect((await confirm(owner, version, requestId)).status).toBe(200);
      throw new Error("Interrupted transaction");
    }),
  ).rejects.toThrow("Interrupted transaction");
  expect((await listAs(context, { collection: "checkout_attempt" })).items).toHaveLength(0);
  expect((await confirm(owner, version, requestId)).status).toBe(200);
}, 20_000);
