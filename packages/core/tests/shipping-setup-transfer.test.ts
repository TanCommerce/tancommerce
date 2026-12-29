import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCmsApiHandler } from "@tanstack/cms-api/http";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { closeStore, commitDocument, getStorage } from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { createPostgresStorage } from "@tanstack/cms-store-postgres";
import { expect, it } from "vite-plus/test";
import { z } from "zod";
import { createTancommerceDefinition, tancommerce } from "../src/index.ts";
import { loadCheckoutShippingMethodsForZone } from "../src/shipping-methods.ts";
import { loadShippingZones } from "../src/shipping-zones.ts";
import { shippingSetupBundleSchema } from "../src/shipping-setup-transfer.ts";

function request(name: string, input: object, staff = true) {
  return createCmsApiHandler()(
    new Request(`https://store.example.test/api/cms/v1/ops/${name}`, {
      method: "POST",
      headers: {
        origin: "https://store.example.test",
        "content-type": "application/json",
        ...(staff ? { cookie: "staff=yes" } : null),
      },
      body: JSON.stringify(input),
    }),
  );
}
const exportedSchema = z.object({ result: shippingSetupBundleSchema });
const previewSchema = z.object({
  result: z.object({
    create: z.int().nonnegative(),
    unchanged: z.int().nonnegative(),
    previewToken: z.hash("sha256"),
  }),
});

it("transfers shipping zones and built-in methods with explicit class mapping and safe retries", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "tc-shipping-setup-"));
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
    await commitDocument("shipping_class", "source-class", {
      name: "Heavy",
      slug: "heavy",
      published: false,
    });
    await commitDocument("shipping_class", "target-class", {
      name: "Target heavy",
      slug: "target-heavy",
      published: false,
    });
    await commitDocument("shipping_zone", "us", {
      name: "United States",
      order: 0,
      locations: [{ type: "country", countryCode: "US" }],
      postcodes: [],
      published: false,
    });
    const common = { zone: "us", enabled: true, published: false };
    await commitDocument("shipping_method", "flat", {
      ...common,
      name: "Flat",
      type: "flat",
      flatRateAmountMinor: 500,
      flatRateCurrency: "USD",
      flatRateClassCosts: [{ shippingClassId: "source-class", amountMinor: 100 }],
    });
    await commitDocument("shipping_method", "free", {
      ...common,
      name: "Free",
      type: "free",
      freeShippingRequirement: "minimum_amount",
      freeShippingMinimumAmount: 5000,
      freeShippingCurrency: "USD",
    });
    await commitDocument("shipping_method", "pickup", {
      ...common,
      name: "Pickup",
      type: "pickup",
      pickup: { location: "Store" },
    });
    await commitDocument("shipping_method", "weight", {
      ...common,
      name: "Weight",
      type: "weight",
      weightRate: { currency: "USD", baseMinor: 100, perGramMinor: 0.1 },
    });
    expect(
      (await request("tancommerceExportShippingSetup", { namespace: "source-shop" }, false)).status,
    ).toBe(403);
    const exported = await request("tancommerceExportShippingSetup", { namespace: "source-shop" });
    expect(exported.status, await exported.clone().text()).toBe(200);
    const bundle = exportedSchema.parse(await exported.json()).result;
    expect(bundle.zones).toHaveLength(1);
    expect(bundle.methods).toHaveLength(4);
    expect(
      (await request("tancommercePreviewShippingSetupImport", { bundle, classMappings: [] }))
        .status,
    ).toBe(400);
    expect(
      (
        await request("tancommercePreviewShippingSetupImport", {
          bundle,
          classMappings: [{ sourceId: "source-class", targetId: "missing" }],
        })
      ).status,
    ).toBe(409);
    const flat = bundle.methods.find(({ config }) => config.type === "flat");
    if (!flat || flat.config.type !== "flat") {
      throw new Error("Missing flat method");
    }
    const invalidFormula = {
      ...bundle,
      methods: bundle.methods.map((method) =>
        method.sourceId === flat.sourceId
          ? {
              ...method,
              config: {
                ...flat.config,
                flatRateAmountMinor: 0,
                flatRateCostExpression: "[unsupported]",
              },
            }
          : method,
      ),
    };
    expect(
      (
        await request("tancommercePreviewShippingSetupImport", {
          bundle: invalidFormula,
          classMappings: [{ sourceId: "source-class", targetId: "target-class" }],
        })
      ).status,
    ).toBe(400);
    const classMappings = [{ sourceId: "source-class", targetId: "target-class" }];
    const preview = await request("tancommercePreviewShippingSetupImport", {
      bundle,
      classMappings,
    });
    expect(preview.status, await preview.clone().text()).toBe(200);
    const plan = previewSchema.parse(await preview.json()).result;
    expect(plan).toMatchObject({ create: 5, unchanged: 0 });
    expect(
      (
        await request("tancommerceImportShippingSetup", {
          bundle,
          classMappings,
          previewToken: "0".repeat(64),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await request(
          "tancommerceImportShippingSetup",
          { bundle, classMappings, previewToken: plan.previewToken },
          false,
        )
      ).status,
    ).toBe(403);
    const imported = await request("tancommerceImportShippingSetup", {
      bundle,
      classMappings,
      previewToken: plan.previewToken,
    });
    expect(imported.status, await imported.clone().text()).toBe(200);
    expect(await imported.json()).toEqual({ result: { created: 5, unchanged: 0 } });
    const repeated = await request("tancommerceImportShippingSetup", {
      bundle,
      classMappings,
      previewToken: plan.previewToken,
    });
    expect(repeated.status, await repeated.clone().text()).toBe(200);
    expect(await repeated.json()).toEqual({ result: { created: 0, unchanged: 5 } });
    const secondBundle = { ...bundle, namespace: "second-shop" };
    const secondPreview = await request("tancommercePreviewShippingSetupImport", {
      bundle: secondBundle,
      classMappings,
    });
    const secondPlan = previewSchema.parse(await secondPreview.json()).result;
    const concurrent = await Promise.all([
      request("tancommerceImportShippingSetup", {
        bundle: secondBundle,
        classMappings,
        previewToken: secondPlan.previewToken,
      }),
      request("tancommerceImportShippingSetup", {
        bundle: secondBundle,
        classMappings,
        previewToken: secondPlan.previewToken,
      }),
    ]);
    expect(concurrent.map(({ status }) => status)).toEqual([200, 200]);
    const counts = await Promise.all(
      concurrent.map(
        async (response) =>
          z
            .object({ result: z.object({ created: z.int(), unchanged: z.int() }) })
            .parse(await response.json()).result,
      ),
    );
    expect(counts.reduce((sum, item) => sum + item.created, 0)).toBe(5);
    expect(counts.reduce((sum, item) => sum + item.unchanged, 0)).toBe(5);
    const storage = await getStorage();
    const page = await storage.queryDocuments({
      collections: ["shipping_method"],
      publishedOnly: false,
      limit: 100,
    });
    const mapped = page.items.find(({ doc }) => doc.name === "Flat" && doc.zone !== "us");
    expect(mapped?.doc.flatRateClassCosts).toEqual([
      { shippingClassId: "target-class", amountMinor: 100 },
    ]);
    const importedZone = (await loadShippingZones()).find(
      ({ id, name }) => id !== "us" && name === "United States",
    );
    if (!importedZone) {
      throw new Error("Missing imported zone");
    }
    const checkoutMethods = await loadCheckoutShippingMethodsForZone(importedZone.id);
    expect(checkoutMethods.map(({ type }) => type).sort((a, b) => a.localeCompare(b))).toEqual([
      "flat",
      "free",
      "pickup",
      "weight",
    ]);
    expect(checkoutMethods.find(({ type }) => type === "flat")).toMatchObject({
      flatRateClassCosts: [{ shippingClassId: "target-class", amountMinor: 100 }],
    });
    expect(checkoutMethods.find(({ type }) => type === "free")).toMatchObject({
      freeShippingRule: {
        freeShippingRequirement: "minimum_amount",
        freeShippingMinimumAmount: 5000,
      },
    });
    if (!mapped) {
      throw new Error("Missing imported method");
    }
    await commitDocument("shipping_method", mapped.id, {
      ...mapped.doc,
      name: "Edited",
      published: false,
    });
    expect(
      (
        await request("tancommerceImportShippingSetup", {
          bundle,
          classMappings,
          previewToken: plan.previewToken,
        })
      ).status,
    ).toBe(409);
  } finally {
    await closeStore();
    await rm(dataDir, { recursive: true, force: true });
  }
}, 30_000);
