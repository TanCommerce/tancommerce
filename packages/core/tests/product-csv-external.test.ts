import { commitDocument } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { z } from "zod";
import { op, staff } from "./checkout-fixture.ts";

function cells(line: string) {
  const values: Array<string> = [];
  let value = "";
  let quoted = false;
  for (let index = 0; index < line.length; index++) {
    const char = line[index];
    if (char === '"') {
      if (quoted && line[index + 1] === '"') {
        value += '"';
        index++;
      } else {
        quoted = !quoted;
      }
    } else if (char === "," && !quoted) {
      values.push(value);
      value = "";
    } else {
      value += char;
    }
  }
  values.push(value);
  return values;
}

it("exports external destinations and optional prices without inventing a SKU or stock", async () => {
  await commitDocument("product", "external-csv", {
    title: "External CSV",
    productType: "external",
    published: true,
    externalUrl: "https://merchant.example.test/item",
    externalButtonText: "Visit merchant",
    externalPriceEnabled: true,
    externalPriceCents: 2500,
    externalCurrency: "USD",
    externalSalePriceEnabled: true,
    externalSalePriceCents: "1999",
    externalSaleStartsOn: "2026-12-01",
    externalSaleEndsOn: "2026-12-31",
    mpn: "00015",
    image: "private-image-id",
  });
  await commitDocument("product", "external-no-price", {
    title: "External no price",
    productType: "external",
    published: true,
    externalUrl: "https://merchant.example.test/no-price",
  });
  await commitDocument("product", "external-invalid", {
    title: "Invalid external",
    productType: "external",
    published: false,
    externalUrl: "javascript:alert(1)",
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
  const lines = result.csv.trimEnd().split("\n");
  const headers = cells(lines[0] ?? "");
  function row(title: string) {
    const values = cells(lines.find((line) => line.includes(title)) ?? "");
    return Object.fromEntries(headers.map((header, index) => [header, values[index] ?? ""]));
  }
  expect(row("External CSV")).toMatchObject({
    Type: "external",
    SKU: "",
    MPN: "00015",
    "External URL": "https://merchant.example.test/item",
    "Button text": "Visit merchant",
    "Regular price": "25.00",
    "Sale price": "19.99",
    "Date sale price starts": "2026-12-01",
    "Date sale price ends": "2026-12-31",
    "TanCommerce currency": "USD",
    Stock: "",
    "In stock?": "1",
  });
  expect(row("External no price")).toMatchObject({
    "Regular price": "",
    "Sale price": "",
    "TanCommerce currency": "",
  });
  expect(result.csv).not.toContain("private-image-id");
  expect(result.omissions).toContainEqual(
    expect.objectContaining({ productId: "external-csv", field: "SKU" }),
  );
  expect(result.omissions).toContainEqual(
    expect.objectContaining({ productId: "external-csv", field: "Images" }),
  );
  expect(result.unsupported).toContainEqual(
    expect.objectContaining({
      productId: "external-invalid",
      reason: expect.stringContaining("HTTP or HTTPS"),
    }),
  );
  expect(result.csv).not.toContain("javascript:");
}, 30_000);
