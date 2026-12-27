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
