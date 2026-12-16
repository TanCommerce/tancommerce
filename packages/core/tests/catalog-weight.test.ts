import { commitDocument, getAs, systemContext } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { loadCatalogSelection } from "../src/cart-store.ts";
import { context, variant, writeVariant } from "./checkout-fixture.ts";

it("resolves variation weight overrides and parent weight inheritance for shipped products", async () => {
  await commitDocument("product", "mug", {
    title: "Mug",
    weight: "1.5",
    published: true,
  });
  await writeVariant("sand");
  const savedVariant = await getAs(systemContext("inspect unset variant weight"), {
    collection: "product_variant",
    id: "sand",
    populate: false,
  });
  expect(savedVariant?.doc.weight).toBe("");

  expect(await getAs(context, { collection: "product", id: "mug", populate: false })).toMatchObject(
    {
      doc: { weight: "1.5" },
    },
  );
  expect(
    await getAs(systemContext("test product shipping weight"), {
      collection: "product",
      id: "mug",
      populate: false,
    }),
  ).toMatchObject({ doc: { weight: "1.5" } });
  expect(await loadCatalogSelection("sand", 2)).toMatchObject({ weight: 1.5 });

  await commitDocument("product_variant", "sand", {
    ...variant,
    sku: "SAND",
    weight: "2",
  });
  expect(await loadCatalogSelection("sand", 2)).toMatchObject({ weight: 2 });

  await commitDocument("product_variant", "sand", {
    ...variant,
    sku: "SAND",
    weight: "0",
  });
  expect(await loadCatalogSelection("sand", 2)).toMatchObject({ weight: 0 });

  await expect(
    commitDocument("product", "negative-weight", { title: "Invalid", weight: "-1" }),
  ).rejects.toThrow();
  await expect(
    commitDocument("product_variant", "sand", { ...variant, sku: "SAND", weight: "1,5" }),
  ).rejects.toThrow();
});
