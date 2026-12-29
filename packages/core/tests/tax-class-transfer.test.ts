import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCmsApiHandler } from "@tanstack/cms-api/http";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { closeStore, commitDocument } from "@tanstack/cms-core/server";
import { createPostgresStorage } from "@tanstack/cms-store-postgres";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { expect, it } from "vite-plus/test";
import { z } from "zod";
import { createTancommerceDefinition, tancommerce } from "../src/index.ts";
import { taxClassBundleSchema } from "../src/tax-class-transfer.ts";

function request(name: string, input?: object, staff = true) {
  return createCmsApiHandler()(
    new Request(`https://store.example.test/api/cms/v1/ops/${name}`, {
      method: input ? "POST" : "GET",
      headers: {
        ...(staff ? { cookie: "staff=yes" } : null),
        ...(input
          ? { origin: "https://store.example.test", "content-type": "application/json" }
          : null),
      },
      body: input ? JSON.stringify(input) : undefined,
    }),
  );
}

it("transfers classes without overwriting and permits subsequent rate imports", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "tc-tax-class-"));
  try {
    const definition = createTancommerceDefinition({ cart: true });
    const connectionString = process.env.TANCOMMERCE_TEST_POSTGRES_URL;
    defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
      blockTypes: [],
      dataDir,
      events: { dispatch: "manual" },
      storage: connectionString
        ? createPostgresStorage({
            connectionString,
            prefix: `tc_${randomUUID().replaceAll("-", "").slice(0, 16)}_`,
          })
        : createPgliteStorage,
      auth: {
        getUser: ({ request: req }) =>
          req.headers.get("cookie") === "staff=yes"
            ? { id: "staff", name: "Staff", email: "staff@example.test", role: "admin" }
            : null,
      },
      plugins: [tancommerce({ definition, resolveCartOwner: () => null })],
    });
    const bundle = { formatVersion: 1, classes: [{ name: "Reduced", slug: "reduced", order: 2 }] };
    expect((await request("tancommercePreviewTaxClassImport", { bundle }, false)).status).toBe(403);
    const response = await request("tancommercePreviewTaxClassImport", { bundle });
    expect(response.status).toBe(200);
    const preview = z
      .object({ result: z.object({ previewToken: z.hash("sha256") }) })
      .parse(await response.json());
    const input = { bundle, previewToken: preview.result.previewToken };
    expect(
      (await request("tancommerceImportTaxClasses", { ...input, previewToken: "0".repeat(64) }))
        .status,
    ).toBe(409);
    const imported = await request("tancommerceImportTaxClasses", input);
    expect(imported.status).toBe(200);
    expect(await imported.json()).toMatchObject({ result: { created: 1, unchanged: 0 } });
    expect(await (await request("tancommerceImportTaxClasses", input)).json()).toMatchObject({
      result: { created: 0, unchanged: 1 },
    });
    const exported = z
      .object({ result: taxClassBundleSchema })
      .parse(await (await request("tancommerceExportTaxClasses")).json());
    expect(exported.result).toEqual(bundle);
    const csv =
      "Country code,State code,Postcode / ZIP,City,Rate %,Tax name,Priority,Compound,Shipping,Tax class\nUS,CA,*,*,8.25,Reduced,1,0,1,reduced\n";
    expect(await (await request("tancommercePreviewTaxRateCsv", { csv })).json()).toMatchObject({
      result: { status: "ready", count: 1 },
    });
    expect(
      await (await request("tancommerceImportTaxRateCsv", { csv, deduplicate: true })).json(),
    ).toMatchObject({
      result: { status: "imported", count: 1, unchanged: 0 },
    });
    expect(
      await (await request("tancommerceImportTaxRateCsv", { csv, deduplicate: true })).json(),
    ).toMatchObject({
      result: { status: "imported", count: 0, unchanged: 1 },
    });
    const rates = z
      .object({ result: z.object({ csv: z.string(), count: z.number() }) })
      .parse(await (await request("tancommerceExportTaxRates")).json());
    expect(rates.result.count).toBe(1);
    expect(rates.result.csv).toContain("reduced");
    const concurrentBundle = {
      formatVersion: 1,
      classes: [{ name: "Zero", slug: "zero-rate", order: 3 }],
    };
    const concurrentPreview = z
      .object({ result: z.object({ previewToken: z.hash("sha256") }) })
      .parse(
        await (
          await request("tancommercePreviewTaxClassImport", { bundle: concurrentBundle })
        ).json(),
      );
    const concurrentInput = {
      bundle: concurrentBundle,
      previewToken: concurrentPreview.result.previewToken,
    };
    const concurrent = await Promise.all([
      request("tancommerceImportTaxClasses", concurrentInput),
      request("tancommerceImportTaxClasses", concurrentInput),
    ]);
    const outcomes = await Promise.all(concurrent.map((response) => response.json()));
    expect(outcomes).toEqual(
      expect.arrayContaining([
        { result: { created: 1, unchanged: 0 } },
        { result: { created: 0, unchanged: 1 } },
      ]),
    );
    const changed = { ...bundle, classes: [{ name: "Changed", slug: "reduced", order: 2 }] };
    expect((await request("tancommercePreviewTaxClassImport", { bundle: changed })).status).toBe(
      409,
    );
    await commitDocument("tax_class", "draft-class", {
      name: "Draft",
      slug: "draft",
      published: false,
    });
    expect(
      (
        await request("tancommercePreviewTaxClassImport", {
          bundle: { formatVersion: 1, classes: [{ name: "Draft", slug: "draft", order: 0 }] },
        })
      ).status,
    ).toBe(409);
  } finally {
    await closeStore();
    await rm(dataDir, { recursive: true, force: true });
  }
});
