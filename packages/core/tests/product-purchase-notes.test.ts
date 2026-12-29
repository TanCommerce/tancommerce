import { expect, it } from "vite-plus/test";
import { parseProductCsvImport } from "../src/product-csv-import.ts";
import { op, staff } from "./checkout-fixture.ts";
import { z } from "zod";

async function importCsv(csv: string, updateExisting = false) {
  const response = await op("tancommerceImportProductsCsv", {
    token: staff,
    method: "POST",
    input: { csv, updateExisting },
  });
  expect(response.status, await response.clone().text()).toBe(200);
  return z
    .object({ result: z.object({ status: z.string(), errors: z.array(z.unknown()) }) })
    .parse(await response.json()).result;
}
it("imports and exports purchase notes, preserves omitted values and rejects oversized input", async () => {
  const base = "Type,SKU,Name,Published,Regular price,TanCommerce currency";
  expect(
    await importCsv(base + ",Purchase note\nsimple,NOTE-1,Note,1,10,USD,Instructions"),
  ).toMatchObject({ status: "imported", errors: [] });

  expect(await importCsv(base + "\nsimple,NOTE-1,Note,1,10,USD", true)).toMatchObject({
    status: "imported",
  });
  const exported = await op("tancommerceExportProductsCsv", {
    token: staff,
    input: { skus: ["NOTE-1"] },
  });
  const csv = z.object({ result: z.object({ csv: z.string() }) }).parse(await exported.json())
    .result.csv;
  expect(parseProductCsvImport(csv).rows[0]?.purchaseNote).toBe("Instructions");
  expect(
    await importCsv(base + ",Purchase note\nsimple,NOTE-1,Note,1,10,USD,", true),
  ).toMatchObject({ status: "imported" });
  expect(
    await importCsv(base + ",Purchase note\nsimple,NOTE-1,Note,1,10,USD," + "x".repeat(2001), true),
  ).toMatchObject({
    status: "invalid",
    errors: [expect.objectContaining({ field: "Purchase note" })],
  });
}, 30_000);
