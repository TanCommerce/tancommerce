import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCmsApiHandler } from "@tanstack/cms-api/http";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { closeStore, commitDocument, getStorage } from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { createTancommerceDefinition, tancommerce } from "tancommerce";
import { productAddOnsCms } from "@tancommerce/product-add-ons";
import { productAddOnsDefinition } from "@tancommerce/product-add-ons/definition";

const origin = "https://addon-import-host.example.test";
const directory = await mkdtemp(join(tmpdir(), "tancommerce-addon-import-host-"));
function operation(name, input, staff = false) {
  return createCmsApiHandler()(
    new Request(`${origin}/api/cms/v1/ops/${name}`, {
      method: "POST",
      headers: {
        origin,
        "content-type": "application/json",
        ...(staff ? { cookie: "staff=admin" } : null),
      },
      body: JSON.stringify(input),
    }),
  );
}
try {
  const commerce = createTancommerceDefinition({ cart: true });
  defineCms(
    defineCmsDefinition({ collections: [], plugins: [commerce, productAddOnsDefinition] }),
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
        tancommerce({ definition: commerce, resolveCartOwner: () => null }),
        productAddOnsCms({
          authorizeImport: ({ session, productId }) =>
            session.user?.id === "staff" && productId === "mug",
        }),
      ],
    },
  );
  await commitDocument("product", "mug", { title: "Mug", published: true });
  const groups = [
    {
      id: "woo-product-addons-12",
      name: "Imported",
      scope: "product",
      productId: "mug",
      enabled: false,
      fields: [{ key: "woo-1", type: "heading", label: "Engraving" }],
    },
  ];
  const previewName = "tancommercePreviewWooAddOnImport";
  const importName = "tancommerceImportWooAddOns";
  assert.ok([401, 403].includes((await operation(previewName, { groups })).status));
  const preview = await operation(previewName, { groups }, true);
  assert.equal(preview.status, 200, await preview.clone().text());
  const { previewToken } = (await preview.json()).result;
  const applied = await operation(importName, { groups, previewToken }, true);
  assert.equal(applied.status, 200, await applied.clone().text());
  assert.equal((await applied.json()).result.created, 1);
  const stored = await (await getStorage()).getDocument("product_add_on_group", groups[0].id);
  assert.equal(stored.doc.enabled, false);
  assert.equal(stored.doc.published, false);
  const replay = await operation(importName, { groups, previewToken }, true);
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).result.unchanged, 1);
  process.stdout.write("Built CMS add-on import verification passed.\n");
} finally {
  await closeStore();
  await rm(directory, { recursive: true, force: true });
}
