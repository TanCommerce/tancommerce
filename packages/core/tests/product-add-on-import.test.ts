import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCmsApiHandler } from "@tanstack/cms-api/http";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { closeStore, commitDocument, getStorage } from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { expect, it } from "vite-plus/test";
import { z } from "zod";
import { productAddOnsCms } from "../../product-add-ons/src/index.ts";
import { productAddOnsDefinition } from "../../product-add-ons/src/definition.ts";
import { createTancommerceDefinition } from "../src/index.ts";

async function operation(name: string, input: object, staff = true) {
  return createCmsApiHandler()(
    new Request(`https://shop.example/api/cms/v1/ops/${name}`, {
      method: "POST",
      headers: {
        origin: "https://shop.example",
        "content-type": "application/json",
        ...(staff ? { cookie: "staff=admin" } : null),
      },
      body: JSON.stringify(input),
    }),
  );
}

it("previews and imports only authorized disabled product groups without overwriting", async () => {
  const directory = await mkdtemp(join(tmpdir(), "addon-import-"));
  try {
    defineCms(
      defineCmsDefinition({
        collections: [],
        plugins: [createTancommerceDefinition({ cart: true }), productAddOnsDefinition],
      }),
      {
        blockTypes: [],
        dataDir: directory,
        storage: createPgliteStorage,
        auth: {
          getUser: ({ request }) =>
            request.headers.get("cookie") === "staff=admin"
              ? { id: "staff", name: "Staff", email: "staff@example.test", role: "admin" }
              : null,
        },
        plugins: [
          productAddOnsCms({
            authorizeImport: ({ session, productId }) =>
              session.user?.id === "staff" && ["mug", "mug-two"].includes(productId),
          }),
        ],
      },
    );
    await commitDocument("product", "mug", { title: "Mug", published: true });
    await commitDocument("product", "other", { title: "Other", published: true });
    await commitDocument("product", "mug-two", { title: "Second mug", published: true });
    const group = {
      id: "woo-product-addons-12",
      name: "Imported",
      scope: "product",
      productId: "mug",
      enabled: false,
      excludeGlobal: true,
      fields: [{ key: "woo-1", type: "heading", label: "Engraving" }],
    };
    const preview = "tancommercePreviewWooAddOnImport";
    const apply = "tancommerceImportWooAddOns";
    expect((await operation(preview, { groups: [group] }, false)).status).toBe(403);
    expect((await operation(preview, { groups: [{ ...group, productId: "other" }] })).status).toBe(
      403,
    );
    expect((await operation(preview, { groups: [{ ...group, enabled: true }] })).status).toBe(400);
    const response = await operation(preview, { groups: [group] });
    expect(response.status, await response.clone().text()).toBe(200);
    const resultSchema = z.object({
      result: z.object({
        previewToken: z.hash("sha256"),
        created: z.int(),
        pending: z.int(),
        unchanged: z.int(),
      }),
    });
    const { result } = resultSchema.parse(await response.json());
    expect(result).toMatchObject({ pending: 1, unchanged: 0, created: 0 });
    const storage = await getStorage();
    expect(await storage.getDocument("product_add_on_group", group.id)).toBeNull();
    expect(
      (
        await operation(apply, {
          groups: [{ ...group, name: "Changed" }],
          previewToken: result.previewToken,
        })
      ).status,
    ).toBe(409);
    const imported = await operation(apply, { groups: [group], previewToken: result.previewToken });
    expect(imported.status, await imported.clone().text()).toBe(200);
    expect(resultSchema.parse(await imported.json()).result.created).toBe(1);
    expect((await storage.getDocument("product_add_on_group", group.id))?.doc).toMatchObject({
      enabled: false,
      published: false,
      productId: "mug",
      excludeGlobal: true,
    });
    const replay = await operation(apply, { groups: [group], previewToken: result.previewToken });
    expect(replay.status).toBe(200);
    expect(resultSchema.parse(await replay.json()).result).toMatchObject({
      created: 0,
      unchanged: 1,
    });
    expect(
      (await operation(preview, { groups: [{ ...group, id: "woo-product-addons-99" }] })).status,
    ).toBe(409);
    expect((await operation(preview, { groups: [{ ...group, name: "Changed" }] })).status).toBe(
      409,
    );
    const second = { ...group, id: "woo-product-addons-13", productId: "mug-two" };
    expect(
      (
        await operation(preview, {
          groups: [second, { ...group, id: "woo-product-addons-14", productId: "other" }],
        })
      ).status,
    ).toBe(403);
    expect(await storage.getDocument("product_add_on_group", second.id)).toBeNull();
    expect((await operation(preview, { groups: [group, group] })).status).toBe(400);
  } finally {
    await closeStore();
    await rm(directory, { recursive: true, force: true });
  }
});
