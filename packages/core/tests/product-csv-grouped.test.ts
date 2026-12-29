import { commitDocument } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { z } from "zod";
import { op, staff } from "./checkout-fixture.ts";

it("exports grouped children in order and omits unrepresentable relationships", async () => {
  for (const name of ["first", "second"]) {
    await commitDocument("product", `group-${name}`, {
      title: name,
      productType: "simple",
      published: true,
    });
    await commitDocument("product_variant", `group-v-${name}`, {
      product: `group-${name}`,
      sku: `GROUP-${name.toUpperCase()}`,
      currency: "USD",
      priceCents: 100,
      published: true,
    });
  }
  await commitDocument("product", "group-good", {
    title: "Ordered group",
    productType: "grouped",
    published: true,
    groupedProducts: ["group-second", "group-first"],
  });
  await commitDocument("product", "group-no-sku", {
    title: "No SKU",
    productType: "simple",
    published: true,
  });
  await commitDocument("product", "group-missing", {
    title: "Incomplete group",
    productType: "grouped",
    published: true,
    groupedProducts: ["group-no-sku"],
  });
  const response = await op("tancommerceExportProductsCsv", { token: staff });
  expect(response.status, await response.clone().text()).toBe(200);
  const { result } = z
    .object({
      result: z.object({
        csv: z.string(),
        omissions: z.array(z.unknown()),
        unsupported: z.array(z.unknown()),
      }),
    })
    .parse(await response.json());
  const ordered = result.csv.split("\n").find((line) => line.includes("Ordered group"));
  expect(ordered).toContain('"GROUP-SECOND, GROUP-FIRST"');
  expect(result.csv).toContain("Incomplete group");
  expect(result.omissions).toContainEqual(
    expect.objectContaining({ productId: "group-missing", field: "Grouped products" }),
  );
  expect(result.omissions).toContainEqual(
    expect.objectContaining({ productId: "group-good", field: "SKU" }),
  );
  expect(result.unsupported).not.toContainEqual(
    expect.objectContaining({ productId: "group-good" }),
  );
}, 30_000);
