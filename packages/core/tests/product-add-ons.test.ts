import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCmsApiHandler } from "@tanstack/cms-api/http";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { closeStore, commitDocument } from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { createPostgresStorage } from "@tanstack/cms-store-postgres";
import { afterEach, expect, it } from "vite-plus/test";
import { createTancommerceDefinition, tancommerce } from "../src/index.ts";
import { productAddOnsCms } from "../../product-add-ons/src/index.ts";
import { productAddOnsDefinition } from "../../product-add-ons/src/definition.ts";

let dataDir: string | undefined;
afterEach(async () => {
  await closeStore();
  if (dataDir) {
    await rm(dataDir, { recursive: true, force: true });
  }
});

async function read(productId: string) {
  const url = new URL("https://shop.example/api/cms/v1/ops/tancommerceGetProductAddOns");
  url.searchParams.set("input", JSON.stringify({ productId }));
  return createCmsApiHandler()(new Request(url));
}

it("keeps merchant configuration private and returns only applicable public fields", async () => {
  dataDir = await mkdtemp(join(tmpdir(), "product-add-ons-"));
  const postgresUrl = process.env.TANCOMMERCE_TEST_POSTGRES_URL;
  const commerce = createTancommerceDefinition();
  defineCms(
    defineCmsDefinition({ collections: [], plugins: [commerce, productAddOnsDefinition] }),
    {
      blockTypes: [],
      events: { dispatch: "manual" },
      plugins: [tancommerce({ definition: commerce }), productAddOnsCms()],
      storage: postgresUrl
        ? () => createPostgresStorage({ connectionString: postgresUrl })
        : createPgliteStorage,
      dataDir,
      auth: { getUser: () => null },
    },
  );
  await commitDocument("product_category", "gifts", { name: "Gifts", published: true });
  await commitDocument("product", "mug", { title: "Mug", categories: ["gifts"], published: true });
  await commitDocument("product", "draft", { title: "Draft", published: false });
  const fields = [
    {
      key: "wrap",
      label: "Wrap",
      type: "choice",
      required: true,
      options: [
        { key: "box", label: "Box" },
        { key: "old", label: "Old", hidden: true },
      ],
    },
  ];
  const group = {
    name: "Private group",
    scope: "global",
    categoryIds: ["gifts"],
    enabled: true,
    fields,
    published: false,
  };
  await commitDocument("product_add_on_group", "gifts", group);
  await expect(
    commitDocument("product_add_on_group", "leak", { ...group, published: true }),
  ).rejects.toThrow();
  await expect(
    commitDocument("product_add_on_group", "bad", { ...group, fields: [] }),
  ).rejects.toThrow();
  const response = await read("mug");
  expect(response.status).toBe(200);
  const body = await response.text();
  expect(body).toContain('"box"');
  expect(body).not.toContain("Private group");
  expect(body).not.toContain('"old"');
  expect((await read("draft")).status).toBe(404);
});
