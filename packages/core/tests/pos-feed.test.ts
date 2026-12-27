import { commitDocument } from "@tanstack/cms-core/server";
import { z } from "zod";
import { expect, it } from "vite-plus/test";
import { op, posFixture, staff, viewer, writeVariant } from "./checkout-fixture.ts";

posFixture.enabled = true;
posFixture.limitedGrants = true;

const feed = (token: string, destination = "pos", knownVersion?: string) =>
  op("tancommerceGetPosCatalogFeed", {
    token,
    input: { destination, ...(knownVersion ? { knownVersion } : null) },
  });

it("generates an authorized current POS snapshot and detects stale versions", async () => {
  expect((await feed(viewer)).status).toBe(403);
  expect((await feed(staff, "unknown")).status).toBe(409);
  await commitDocument("product", "feed-hidden", {
    title: "Hidden",
    published: true,
    posVisible: false,
  });
  await commitDocument("product_variant", "feed-hidden-v", {
    product: "feed-hidden",
    sku: "hidden",
    currency: "USD",
    priceCents: 100,
    inventory: 1,
    published: true,
  });
  const first = await feed(staff);
  expect(first.status).toBe(200);
  const body = await first.json();
  expect(body).toMatchObject({
    result: { destination: "pos", schemaVersion: 1, status: "updated" },
  });
  expect(JSON.stringify(body)).not.toContain("feed-hidden-v");
  const version = z.object({ result: z.object({ version: z.hash("sha256") }) }).parse(body)
    .result.version;
  expect(await (await feed(staff, "pos", version)).json()).toMatchObject({
    result: { status: "unchanged", version },
  });
  await writeVariant("sand", { priceCents: 2500 });
  const updated = await (await feed(staff, "pos", version)).json();
  expect(updated).toMatchObject({
    result: {
      status: "updated",
      items: expect.arrayContaining([expect.objectContaining({ variantId: "sand", amount: 2500 })]),
    },
  });
  expect(
    z.object({ result: z.object({ version: z.hash("sha256") }) }).parse(updated).result.version,
  ).not.toBe(version);
});
