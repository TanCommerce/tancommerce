import { randomUUID } from "node:crypto";
import { listAs } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { downloadGrantCollection } from "../src/collections/index.ts";
import {
  authorizeOwnedDownload,
  listAuthorizedAdminDownloadGrants,
} from "../src/download-entitlements.ts";
import {
  context,
  confirm,
  getQuoteVersion,
  op,
  owner,
  setAdjustments,
  setItem,
  staff,
  viewer,
} from "./checkout-fixture.ts";
import { commitDocument } from "@tanstack/cms-core/server";

const bulk = (token: string, orderIds: Array<string>) =>
  op("tancommerceBulkRegenerateAdminDownloadPermissions", {
    token,
    method: "POST",
    input: { orderIds, confirmReplace: true },
  });

it("lets authorized staff revoke and restore a paid order's download without resetting its limits", async () => {
  await commitDocument("product", "mug", {
    title: "Manual",
    published: true,
    downloadFiles: [{ assetId: "private-manual", name: "Manual.pdf" }],
    downloadLimit: 2,
    downloadExpiryDays: 7,
  });
  setAdjustments({ shipping: 0, discount: 2300, tax: 0 });
  expect((await setItem(owner, "sand", 1)).status).toBe(200);
  const completed = await confirm(owner, await getQuoteVersion(owner), randomUUID());
  expect(completed.status).toBe(200);
  const body: unknown = await completed.json();
  const { z } = await import("zod");
  const orderId = z.object({ result: z.object({ orderId: z.string() }) }).parse(body)
    .result.orderId;
  const list = (token: string) =>
    op("tancommerceListAdminDownloadGrants", { token, input: { orderId } });
  const response = await list(staff);
  expect(response.status, await response.clone().text()).toBe(200);
  const result = z
    .object({
      result: z.array(
        z.object({
          grantId: z.string(),
          revision: z.int(),
          revoked: z.boolean(),
          authorizedDownloads: z.int(),
        }),
      ),
    })
    .parse(await response.json()).result;
  const grant = result[0];
  if (!grant) {
    throw new Error("Expected a download grant.");
  }
  expect(JSON.stringify(result)).not.toContain("private-manual");
  expect((await list(viewer)).status).toBe(403);
  expect((await list("")).status).toBe(403);
  await authorizeOwnedDownload("tancommerce", "shopper:first", grant.grantId);
  const fresh = z
    .object({ result: z.array(z.object({ revision: z.int() })) })
    .parse(await (await list(staff)).json()).result[0];
  if (!fresh) {
    throw new Error("Expected a current revision.");
  }
  const change = (token: string, revision: number, revoked: boolean, id = orderId) =>
    op("tancommerceSetAdminDownloadAccess", {
      method: "POST",
      token,
      input: { orderId: id, grantId: grant.grantId, expectedRevision: revision, revoked },
    });
  expect((await change(viewer, fresh.revision, true)).status).toBe(403);
  expect((await change(staff, grant.revision, true)).status).toBe(409);
  expect((await change(staff, fresh.revision, true)).status).toBe(200);
  await expect(
    authorizeOwnedDownload("tancommerce", "shopper:first", grant.grantId),
  ).rejects.toThrow();
  const revoked = z
    .object({ result: z.array(z.object({ revision: z.int() })) })
    .parse(await (await list(staff)).json()).result[0];
  if (!revoked) {
    throw new Error("Expected a revoked grant.");
  }
  const restored = await change(staff, revoked.revision, false);
  expect(restored.status, await restored.clone().text()).toBe(200);
  expect(await authorizeOwnedDownload("tancommerce", "shopper:first", grant.grantId)).toMatchObject(
    { authorizedDownloads: 2 },
  );
  const stored = (await listAs(context, { collection: downloadGrantCollection.name })).items[0];
  expect(stored?.doc).toMatchObject({ downloadCount: 2, downloadLimit: 2 });
  const current = z
    .object({ result: z.array(z.object({ revision: z.int() })) })
    .parse(await (await list(staff)).json()).result[0];
  if (!current) {
    throw new Error("Expected a current grant.");
  }
  expect((await change(staff, current.revision, true)).status).toBe(200);
  const exhausted = z
    .object({ result: z.array(z.object({ revision: z.int() })) })
    .parse(await (await list(staff)).json()).result[0];
  if (!exhausted) {
    throw new Error("Expected an exhausted grant.");
  }
  expect((await change(staff, exhausted.revision, false)).status).toBe(409);
  await expect(
    listAuthorizedAdminDownloadGrants({
      storeId: "other-store",
      orderId,
      authorize: () => true,
    }),
  ).rejects.toThrow();
  await expect(
    listAuthorizedAdminDownloadGrants({
      storeId: "tancommerce",
      orderId,
      authorize: () => false,
    }),
  ).rejects.toThrow();
});

it("regenerates current files without resetting existing usage or restoring revoked access", async () => {
  const product = {
    title: "Manual",
    published: true,
    downloadFiles: [
      { assetId: "keep", name: "Keep.pdf" },
      { assetId: "remove", name: "Remove.pdf" },
    ],
    downloadLimit: 2,
    downloadExpiryDays: 7,
  };
  await commitDocument("product", "mug", product);
  setAdjustments({ shipping: 0, discount: 2300, tax: 0 });
  expect((await setItem(owner, "sand", 1)).status).toBe(200);
  const completed = await confirm(owner, await getQuoteVersion(owner), randomUUID());
  expect(completed.status).toBe(200);
  const { z } = await import("zod");
  const orderId = z
    .object({ result: z.object({ orderId: z.string() }) })
    .parse(await completed.json()).result.orderId;
  const list = () =>
    listAuthorizedAdminDownloadGrants({
      storeId: "tancommerce",
      orderId,
      authorize: () => true,
    });
  const original = await list();
  const keep = original.find((item) => item.fileName === "Keep.pdf");
  const remove = original.find((item) => item.fileName === "Remove.pdf");
  if (!keep || !remove) {
    throw new Error("Expected both grants.");
  }
  await authorizeOwnedDownload("tancommerce", "shopper:first", keep.grantId);
  const revoke = await op("tancommerceSetAdminDownloadAccess", {
    token: staff,
    method: "POST",
    input: {
      orderId,
      grantId: keep.grantId,
      expectedRevision: (await list()).find((item) => item.grantId === keep.grantId)!.revision,
      revoked: true,
    },
  });
  expect(revoke.status).toBe(200);
  await commitDocument("product", "mug", {
    ...product,
    downloadLimit: 3,
    downloadFiles: [
      { assetId: "keep", name: "Keep.pdf" },
      { assetId: "new", name: "New.pdf" },
    ],
  });
  const regenerate = (token: string, confirmReplace = true) =>
    op("tancommerceRegenerateAdminDownloadPermissions", {
      token,
      method: "POST",
      input: { orderId, confirmReplace },
    });
  expect((await regenerate(viewer)).status).toBe(403);
  expect((await regenerate(staff, false)).status).toBe(400);
  const response = await regenerate(staff);
  expect(response.status, await response.clone().text()).toBe(200);
  expect(await response.json()).toMatchObject({
    result: { status: "regenerated", created: 1, retained: 1, revoked: 1 },
  });
  const updated = await list();
  expect(updated).toHaveLength(2);
  expect(updated.find((item) => item.grantId === keep.grantId)).toMatchObject({
    authorizedDownloads: 1,
    downloadLimit: 3,
    revoked: true,
    expiresAt: keep.expiresAt,
  });
  expect(updated.find((item) => item.fileName === "New.pdf")).toMatchObject({
    authorizedDownloads: 0,
    available: true,
  });
  await expect(
    authorizeOwnedDownload("tancommerce", "shopper:first", remove.grantId),
  ).rejects.toThrow();
  await expect(
    authorizeOwnedDownload("tancommerce", "shopper:first", keep.grantId),
  ).rejects.toThrow();
  const repeated = await regenerate(staff);
  expect(repeated.status).toBe(200);
  expect(await repeated.json()).toMatchObject({ result: { created: 0, retained: 2, revoked: 0 } });
  await commitDocument("product", "mug", {
    ...product,
    downloadFiles: [{ assetId: "keep", name: "Renamed.pdf" }],
  });
  const conflict = await regenerate(staff);
  expect(conflict.status).toBe(409);
  expect(await list()).toEqual(updated);
  const missing = `checkout-${"0".repeat(64)}`;
  expect((await bulk(viewer, [orderId])).status).toBe(403);
  expect((await bulk(staff, [orderId, orderId])).status).toBe(400);
  expect(
    (
      await bulk(
        staff,
        Array.from({ length: 26 }, (_, i) => `checkout-${i.toString(16).padStart(64, "0")}`),
      )
    ).status,
  ).toBe(400);
  const partial = await bulk(staff, [orderId, missing]);
  expect(partial.status, await partial.clone().text()).toBe(200);
  expect(await partial.json()).toMatchObject({
    result: {
      results: [
        { orderId, status: "ineligible" },
        { orderId: missing, status: "not_found" },
      ],
    },
  });
  await commitDocument("product", "mug", product);
  const repaired = await bulk(staff, [orderId, missing]);
  expect(repaired.status, await repaired.clone().text()).toBe(200);
  expect(await repaired.json()).toMatchObject({
    result: {
      results: [
        { orderId, status: "regenerated", created: 0, retained: 2, revoked: 1 },
        { orderId: missing, status: "not_found" },
      ],
    },
  });
});

it("multiplies opted-in download limits by purchased quantity on issue and regeneration", async () => {
  const product = {
    title: "Manual",
    published: true,
    downloadFiles: [{ assetId: "per-unit-manual", name: "Manual.pdf" }],
    downloadLimit: 2,
    downloadLimitPerUnit: true,
    downloadExpiryDays: 0,
  };
  await commitDocument("product", "mug", product);
  setAdjustments({ shipping: 0, discount: 4600, tax: 0 });
  expect((await setItem(owner, "sand", 2)).status).toBe(200);
  const completed = await confirm(owner, await getQuoteVersion(owner), randomUUID());
  expect(completed.status).toBe(200);
  const { z } = await import("zod");
  const orderId = z
    .object({ result: z.object({ orderId: z.string() }) })
    .parse(await completed.json()).result.orderId;
  const list = () =>
    listAuthorizedAdminDownloadGrants({
      storeId: "tancommerce",
      orderId,
      authorize: () => true,
    });
  expect(await list()).toMatchObject([{ downloadLimit: 4 }]);
  await commitDocument("product", "mug", { ...product, downloadLimit: 3 });
  const regenerated = await op("tancommerceRegenerateAdminDownloadPermissions", {
    token: staff,
    method: "POST",
    input: { orderId, confirmReplace: true },
  });
  expect(regenerated.status, await regenerated.clone().text()).toBe(200);
  expect(await list()).toMatchObject([{ downloadLimit: 6 }]);
}, 60_000);
