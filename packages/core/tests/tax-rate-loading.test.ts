import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { closeStore, commitDocument } from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { afterEach, expect, it } from "vite-plus/test";
import {
  createTancommerceDefinition,
  loadPublishedTaxRateCandidates,
  loadPublishedTaxRateDisplayNames,
  tancommerce,
} from "../src/index.ts";

let dataDir: string | undefined;

afterEach(async () => {
  await closeStore();
  if (dataDir) {
    await rm(dataDir, { recursive: true, force: true });
    dataDir = undefined;
  }
});

it("loads only published tax rates from TanStack CMS storage", async () => {
  dataDir = await mkdtemp(join(tmpdir(), "tancommerce-tax-rate-loading-"));
  const definition = createTancommerceDefinition({ cart: true });
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    dataDir,
    storage: createPgliteStorage,
    events: { dispatch: "manual" },
    plugins: [tancommerce({ definition, resolveCartOwner: () => null })],
  });

  await commitDocument("tax_rate", "published-rate", {
    name: "Published rate",
    country: "NG",
    region: "LA",
    rateBps: 750,
    priority: 1,
    taxClass: "reduced-rate",
    postcodes: [{ pattern: "101*" }],
    cities: [{ city: "Lagos" }],
    compound: true,
    shipping: false,
    published: true,
  });
  await commitDocument("tax_rate", "draft-rate", {
    name: "Draft rate",
    country: "NG",
    rateBps: 900,
    published: false,
  });

  await expect(loadPublishedTaxRateCandidates()).resolves.toEqual([
    {
      id: "published-rate",
      country: "NG",
      region: "LA",
      rateBps: 750,
      priority: 1,
      taxClass: "reduced-rate",
      postcodes: ["101*"],
      cities: ["Lagos"],
      compound: true,
      shipping: false,
    },
  ]);
  await expect(
    loadPublishedTaxRateDisplayNames(["published-rate", "draft-rate", "missing-rate"]),
  ).resolves.toEqual([{ rateId: "published-rate", name: "Published rate" }]);
});
