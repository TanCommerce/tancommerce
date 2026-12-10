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
  listAs,
  listPending,
  systemContext,
} from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { afterEach, beforeEach, expect, it } from "vite-plus/test";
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
    storage: createPgliteStorage,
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
  const versionSchema = z.object({ result: z.object({ version: z.hash("sha256") }) });
  const quoteVersion = (body: unknown) => versionSchema.parse(body).result.version;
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
