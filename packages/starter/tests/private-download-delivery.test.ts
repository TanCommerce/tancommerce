import { commitDocument, resolveMediaAdapter } from "@tanstack/cms-core/server";
import { handleMediaApi } from "@tanstack/cms-api/http";
import { expect, it } from "vite-plus/test";
import { z } from "zod";
import "./checkout-host-fixture.ts";
import {
  cmsOperation,
  confirmCart,
  createCart,
  origin,
  setShopperOwnerResolver,
} from "./checkout-host-fixture.ts";
import { handleStarterPrivateDownload } from "../src/private-download.server.ts";
import { createShopperCookie } from "../src/shopper-session.ts";
import { addToCart } from "../src/checkout-host.ts";

const assetId = "download-test-manual-001";
const downloadBytes = new TextEncoder().encode("Private manual contents");

it("serves a private download only to its shopper after storage succeeds", async () => {
  await commitDocument("product", "mug", {
    title: "Mug",
    productType: "digital",
    published: true,
    downloadFiles: [{ assetId, name: "Product manual.pdf" }],
    downloadLimit: 1,
    downloadExpiryDays: 0,
  });
  await commitDocument("product_variant", "sand", {
    product: "mug",
    priceCents: 0,
    currency: "USD",
    inventory: 1,
    sku: "SAND",
    published: true,
  });
  const cookie = await createCart();
  const orderId = await confirmCart(cookie);
  const response = await cmsOperation("tancommerceListMyDownloads", { orderId }, cookie);
  const page = z
    .object({
      result: z.object({
        items: z.array(z.object({ grantId: z.string(), available: z.boolean() })),
      }),
    })
    .parse(await response.json());
  expect(page.result.items).toHaveLength(1);
  expect(page.result.items[0]?.available).toBe(true);
  const grantId = page.result.items[0]?.grantId;
  if (!grantId) {
    throw new Error("The zero-total checkout did not issue a download grant.");
  }

  const url = `${origin}/api/downloads/${grantId}`;
  const foreignSession = createShopperCookie(new Request(origin));
  if (!foreignSession) {
    throw new Error("A second shopper session could not be created.");
  }
  expect(
    (
      await handleStarterPrivateDownload(
        new Request(url, { headers: { cookie: foreignSession.token } }),
        grantId,
      )
    ).status,
  ).toBe(404);

  const ownerRequest = () => new Request(url, { headers: { cookie } });
  expect((await handleStarterPrivateDownload(ownerRequest(), grantId)).status).toBe(404);

  const media = resolveMediaAdapter();
  const originalPublicUrl = media.publicUrl;
  media.publicUrl = () => "https://public.example.test/private-object";
  try {
    expect((await handleStarterPrivateDownload(ownerRequest(), grantId)).status).toBe(503);
  } finally {
    media.publicUrl = originalPublicUrl;
  }

  await media.put(assetId, downloadBytes, { contentType: "application/pdf" });
  const directMediaResponse = await handleMediaApi(
    new Request(`${origin}/api/media/${assetId}`),
    assetId,
  );
  expect(directMediaResponse.status).toBe(404);

  const simultaneous = await Promise.all([
    handleStarterPrivateDownload(ownerRequest(), grantId),
    handleStarterPrivateDownload(ownerRequest(), grantId),
  ]);
  const statuses = simultaneous.map(({ status }) => status).sort((left, right) => left - right);
  expect(statuses).toEqual([200, 404]);
  const download = simultaneous.find(({ status }) => status === 200);
  if (!download) {
    throw new Error("The authorized shopper could not retrieve the private download.");
  }
  expect(download.headers.get("cache-control")).toBe("private, no-store, no-transform");
  expect(download.headers.get("x-content-type-options")).toBe("nosniff");
  expect(download.headers.get("content-disposition")).toContain('filename="Product manual.pdf"');
  expect(download.headers.get("content-type")).toBe("application/octet-stream");
  expect(new Uint8Array(await download.arrayBuffer())).toEqual(downloadBytes);
}, 20_000);

it("serves a private download to its host-authenticated shopper owner", async () => {
  setShopperOwnerResolver((request) => {
    const cookie = request.headers.get("cookie");
    return cookie === "store-shopper=alice"
      ? "account:alice"
      : cookie === "store-shopper=bob"
        ? "account:bob"
        : null;
  });
  await commitDocument("product", "mug", {
    title: "Mug",
    productType: "digital",
    published: true,
    downloadFiles: [{ assetId, name: "Product manual.pdf" }],
    downloadLimit: 1,
    downloadExpiryDays: 0,
  });
  await commitDocument("product_variant", "sand", {
    product: "mug",
    priceCents: 0,
    currency: "USD",
    inventory: 1,
    sku: "SAND",
    published: true,
  });
  const ownerCookie = "store-shopper=alice";
  const added = await addToCart(
    new Request(origin + "/checkout/cart", {
      method: "POST",
      headers: { origin, cookie: ownerCookie },
      body: new URLSearchParams({ variantId: "sand" }),
    }),
  );
  expect(added.status).toBe(303);
  expect(added.headers.get("set-cookie")).toBeNull();

  const orderId = await confirmCart(ownerCookie);
  const response = await cmsOperation("tancommerceListMyDownloads", { orderId }, ownerCookie);
  const page = z
    .object({ result: z.object({ items: z.array(z.object({ grantId: z.string() })) }) })
    .parse(await response.json());
  const grantId = page.result.items[0]?.grantId;
  if (!grantId) {
    throw new Error("The host-authenticated checkout did not issue a download grant.");
  }

  const media = resolveMediaAdapter();
  await media.put(assetId, downloadBytes, { contentType: "application/pdf" });
  const owned = await handleStarterPrivateDownload(
    new Request(`${origin}/api/downloads/${grantId}`, { headers: { cookie: ownerCookie } }),
    grantId,
  );
  const foreign = await handleStarterPrivateDownload(
    new Request(`${origin}/api/downloads/${grantId}`, {
      headers: { cookie: "store-shopper=bob" },
    }),
    grantId,
  );

  expect(owned.status).toBe(200);
  expect(foreign.status).toBe(404);
});
