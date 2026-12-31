import { loadStoreTaxSettingsPolicy } from "../src/store-checkout-tax-policy.server.ts";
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
import { storeSetupBundleSchema } from "../src/store-setup-transfer.ts";
import { loadStoreTimeZone } from "../src/store-time-zone.ts";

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

const resultSchema = z.object({
  result: z.object({
    bundle: storeSetupBundleSchema,
    targetRevision: z.hash("sha256"),
  }),
});

it("exports only allowed settings and atomically imports a reviewed, revision-checked bundle", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "tc-store-setup-"));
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
    await commitDocument("store_settings", "unrelated-secret", {
      key: "provider_credentials",
      valueJson: "do-not-export",
      published: false,
    });
    expect((await request("tancommerceExportStoreSetup", undefined, false)).status).toBe(403);
    const response = await request("tancommerceExportStoreSetup");
    expect(response.status, await response.clone().text()).toBe(200);
    const text = await response.text();
    expect(text).not.toMatch(/do-not-export|provider_credentials|unrelated-secret/);
    const original = resultSchema.parse(JSON.parse(text)).result;
    const bundle = {
      ...original.bundle,
      settings: {
        ...original.bundle.settings,
        profile: { name: "Clay Shop" },
        taxPolicy: {
          calculationBasedOn: "base" as const,
          shopTaxAddress: { country: "NG", city: "Lagos" },
          priceBasis: "inclusive" as const,
          rounding: "subtotal" as const,
          taxDisplayShop: "inclusive" as const,
          taxDisplayCart: "exclusive" as const,
          taxTotalDisplay: "single" as const,
          priceDisplaySuffix: "incl. tax",
        },
        sellingCountries: { mode: "include", countries: ["NG", "GH"] },
        visibility: { mode: "private", scope: "commerce" },
        guestCheckoutEnabled: false,
        requirePaymentSelection: true,
        checkoutPrivacyNotice: "We use your data to fulfill orders.",
        registrationPrivacyNotice: "We use your data to manage your account.",
        weekStartsOn: 0,
        timeZone: "Africa/Lagos",
        weightUnit: "kg",
        dimensionUnit: "cm",
        currencyPresentation: {
          position: "right" as const,
          decimalSeparator: ".",
          groupSeparator: ",",
          fractionDigits: 2,
        },
      },
    };
    const preview = await request("tancommercePreviewStoreSetupImport", { bundle });
    expect(preview.status, await preview.clone().text()).toBe(200);
    const previewResult = z
      .object({
        result: z.object({
          targetRevision: z.hash("sha256"),
          previewToken: z.hash("sha256"),
          changed: z.array(z.string()),
        }),
      })
      .parse(await preview.json()).result;
    expect(previewResult.targetRevision).toBe(original.targetRevision);
    expect(previewResult.changed).toContain("guestCheckoutEnabled");
    expect(
      (
        await request(
          "tancommerceImportStoreSetup",
          {
            bundle,
            targetRevision: original.targetRevision,
            previewToken: previewResult.previewToken,
          },
          false,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await request("tancommercePreviewStoreSetupImport", {
          bundle: { ...bundle, settings: { ...bundle.settings, stripeSecret: "secret" } },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await request("tancommercePreviewStoreSetupImport", {
          bundle: {
            ...bundle,
            settings: { ...bundle.settings, sellingCountries: { mode: "include", countries: [] } },
          },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await request("tancommercePreviewStoreSetupImport", {
          bundle: {
            ...bundle,
            settings: {
              ...bundle.settings,
              taxPolicy: { ...bundle.settings.taxPolicy, shopTaxAddress: null },
            },
          },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await request("tancommerceImportStoreSetup", {
          bundle: { ...bundle, settings: { ...bundle.settings, profile: { name: "Unreviewed" } } },
          targetRevision: original.targetRevision,
          previewToken: previewResult.previewToken,
        })
      ).status,
    ).toBe(400);
    const attempts = await Promise.all([
      request("tancommerceImportStoreSetup", {
        bundle,
        targetRevision: original.targetRevision,
        previewToken: previewResult.previewToken,
      }),
      request("tancommerceImportStoreSetup", {
        bundle,
        targetRevision: original.targetRevision,
        previewToken: previewResult.previewToken,
      }),
    ]);
    expect(attempts.map(({ status }) => status).sort((a, b) => a - b)).toEqual([200, 409]);
    const exported = resultSchema.parse(
      await (await request("tancommerceExportStoreSetup")).json(),
    ).result;
    expect(exported.bundle.settings).toEqual(bundle.settings);
    expect(exported.targetRevision).not.toBe(original.targetRevision);
    const checks = [
      ["tancommerceGetStoreProfileSettings", { name: "Clay Shop" }],
      ["tancommerceGetSellingCountriesSettings", { mode: "include", countries: ["NG", "GH"] }],
      [
        "tancommerceGetCurrencyPresentationSettings",
        { settings: bundle.settings.currencyPresentation },
      ],
      ["tancommerceGetStoreVisibilitySettings", { mode: "private", scope: "commerce" }],
      ["tancommerceGetGuestCheckoutSettings", { guestCheckoutEnabled: false }],
      ["tancommerceGetPaymentSelectionSettings", { requireSelection: true }],
      [
        "tancommerceGetCheckoutPrivacyNoticeSettings",
        { notice: bundle.settings.checkoutPrivacyNotice },
      ],
      [
        "tancommerceGetRegistrationPrivacyNoticeSettings",
        { notice: bundle.settings.registrationPrivacyNotice },
      ],
      ["tancommerceGetStoreCalendarSettings", { weekStartsOn: 0 }],
      ["tancommerceGetWeightUnitSettings", { unit: "kg" }],
      ["tancommerceGetDimensionUnitSettings", { unit: "cm" }],
    ] as const;
    for (const [name, expected] of checks) {
      const result = await request(name);
      expect(result.status, await result.clone().text()).toBe(200);
      expect(await result.json()).toMatchObject({ result: expected });
    }
    expect(await loadStoreTimeZone()).toBe("Africa/Lagos");
    expect(await loadStoreTaxSettingsPolicy()).toMatchObject({
      ...bundle.settings.taxPolicy,
    });
    const unrelated = await (await getStorage()).getDocument("store_settings", "unrelated-secret");
    expect(unrelated?.doc.valueJson).toBe("do-not-export");
    const restorePreview = await request("tancommercePreviewStoreSetupImport", {
      bundle: original.bundle,
    });
    const restorePlan = z
      .object({
        result: z.object({
          targetRevision: z.hash("sha256"),
          previewToken: z.hash("sha256"),
        }),
      })
      .parse(await restorePreview.json()).result;
    const restore = await request("tancommerceImportStoreSetup", {
      bundle: original.bundle,
      targetRevision: exported.targetRevision,
      previewToken: restorePlan.previewToken,
    });
    expect(restore.status, await restore.clone().text()).toBe(200);
    const restored = resultSchema.parse(
      await (await request("tancommerceExportStoreSetup")).json(),
    ).result;
    expect(restored.bundle).toEqual(original.bundle);
    const stalePreview = await request("tancommercePreviewStoreSetupImport", {
      bundle: original.bundle,
    });
    const stalePlan = z
      .object({
        result: z.object({
          targetRevision: z.hash("sha256"),
          previewToken: z.hash("sha256"),
        }),
      })
      .parse(await stalePreview.json()).result;
    await commitDocument("store_settings", "tax-calculation-based-on", {
      key: "tax_calculation_based_on",
      valueJson: "billing",
      published: false,
    });
    const stale = await request("tancommerceImportStoreSetup", {
      bundle: original.bundle,
      targetRevision: stalePlan.targetRevision,
      previewToken: stalePlan.previewToken,
    });
    expect(stale.status).toBe(409);
  } finally {
    await closeStore();
    await rm(dataDir, { recursive: true, force: true });
  }
}, 30_000);
