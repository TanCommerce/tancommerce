import { expect, it } from "vite-plus/test";
import type { IndexedDocumentRecord, StorageOps } from "@tanstack/cms-core/storage";
import { loadPublishedShippingZones, resolveShippingZone } from "../src/index.ts";
import type { ShippingZoneCandidate } from "../src/index.ts";
import { shippingZoneCollection } from "../src/collections/index.ts";

function zone(
  id: string,
  input: Partial<Omit<ShippingZoneCandidate, "id" | "name">> & { name?: string } = {},
): ShippingZoneCandidate {
  return {
    id,
    name: input.name ?? id,
    order: input.order ?? 0,
    locations: input.locations ?? [],
    postcodes: input.postcodes ?? [],
  };
}

function storedZone(
  id: string,
  doc: IndexedDocumentRecord["doc"],
  overrides: Partial<IndexedDocumentRecord> = {},
): IndexedDocumentRecord {
  return {
    collection: shippingZoneCollection.name,
    id,
    doc,
    updatedAt: "2026-12-16T00:00:00.000Z",
    published: true,
    locale: "en",
    slug: null,
    title: id,
    publishAt: null,
    unpublishAt: null,
    deletedAt: null,
    ...overrides,
  };
}

it("selects the first matching country, region and postcode zone, then the fallback", () => {
  const zones = [
    zone("world", { order: 99 }),
    zone("us", {
      order: 20,
      locations: [{ type: "country", countryCode: "US" }],
    }),
    zone("new-york", {
      order: 10,
      locations: [{ type: "region", countryCode: "US", regionCode: "NY" }],
      postcodes: ["10001...10020", "1003*"],
    }),
  ];

  expect(
    resolveShippingZone({ zones, destination: { country: "us", region: "ny", postcode: "10005" } }),
  ).toEqual({ id: "new-york", name: "new-york" });
  expect(
    resolveShippingZone({ zones, destination: { country: "US", region: "NY", postcode: "10101" } }),
  ).toEqual({ id: "us", name: "us" });
  expect(resolveShippingZone({ zones, destination: { country: "CA", region: "ON" } })).toEqual({
    id: "world",
    name: "world",
  });
});

it("supports normalized exact postcodes, prefix wildcards, ranges, and US ZIP+4", () => {
  const zones = [
    zone("uk-exact", {
      locations: [{ type: "country", countryCode: "GB" }],
      postcodes: ["SW1A 1AA"],
    }),
  ];
  expect(
    resolveShippingZone({ zones, destination: { country: "GB", postcode: "sw1a-1aa" } }),
  ).toEqual({ id: "uk-exact", name: "uk-exact" });
  expect(
    resolveShippingZone({
      zones: [
        zone("uk-prefix", {
          locations: [{ type: "country", countryCode: "GB" }],
          postcodes: ["CB2*"],
        }),
      ],
      destination: { country: "GB", postcode: "CB23 1EX" },
    }),
  ).toEqual({ id: "uk-prefix", name: "uk-prefix" });
  expect(
    resolveShippingZone({
      zones: [
        zone("uk-range", {
          locations: [{ type: "country", countryCode: "GB" }],
          postcodes: ["SW1A1A0...SW1A1AZ"],
        }),
      ],
      destination: { country: "GB", postcode: "SW1A 1AA" },
    }),
  ).toEqual({ id: "uk-range", name: "uk-range" });
  expect(
    resolveShippingZone({
      zones: [
        zone("us-zip", {
          locations: [{ type: "country", countryCode: "US" }],
          postcodes: ["90210"],
        }),
      ],
      destination: { country: "US", postcode: "90210-1234" },
    }),
  ).toEqual({ id: "us-zip", name: "us-zip" });
});

it("requires a destination country and a postcode when a matching zone is postcode-limited", () => {
  const zones = [
    zone("limited", {
      locations: [{ type: "country", countryCode: "NG" }],
      postcodes: ["101*"],
    }),
    zone("world", { order: 99 }),
  ];
  expect(resolveShippingZone({ zones, destination: { country: "NG" } })).toEqual({
    id: "world",
    name: "world",
  });
  expect(resolveShippingZone({ zones, destination: { country: "" } })).toBeNull();
});

it("rejects ambiguous fallback zones, duplicate IDs and invalid zone configuration", () => {
  expect(() =>
    resolveShippingZone({
      zones: [zone("world-a"), zone("world-b")],
      destination: { country: "NG" },
    }),
  ).toThrow("Published shipping-zone configuration is invalid.");
  expect(() =>
    resolveShippingZone({
      zones: [zone("same"), zone("same", { order: 1 })],
      destination: { country: "NG" },
    }),
  ).toThrow("Published shipping-zone configuration is invalid.");
  expect(() =>
    resolveShippingZone({
      zones: [zone("bad", { postcodes: ["10*1"] })],
      destination: { country: "NG" },
    }),
  ).toThrow("Published shipping-zone configuration is invalid.");
});

it("loads published zones from CMS storage, filters drafts and deletions, and pages results", async () => {
  const rows = Array.from({ length: 102 }, (_, index) => {
    const id = `zone-${String(index).padStart(3, "0")}`;
    return storedZone(id, { name: id, order: index, locations: [], postcodes: [] });
  });
  rows.push(
    storedZone("draft", { name: "Draft", locations: [] }, { published: false }),
    storedZone("deleted", { name: "Deleted", locations: [] }, { deletedAt: "2026-12-16" }),
  );
  const requests: Array<{ limit?: number; offset?: number; publishedOnly?: boolean }> = [];
  const storage: Pick<StorageOps, "queryDocuments"> = {
    async queryDocuments(query) {
      requests.push(query);
      const eligible = rows.filter((row) => row.published && !row.deletedAt);
      const offset = query.offset ?? 0;
      const limit = query.limit ?? eligible.length;
      return { items: eligible.slice(offset, offset + limit), total: eligible.length };
    },
  };

  const zones = await loadPublishedShippingZones(storage);
  expect(zones).toHaveLength(102);
  expect(zones.some((candidate) => candidate.id === "draft" || candidate.id === "deleted")).toBe(
    false,
  );
  expect(
    requests.map(({ offset, limit, publishedOnly }) => [offset, limit, publishedOnly]),
  ).toEqual([
    [0, 100, true],
    [100, 100, true],
  ]);
});

it("fails closed when published zone storage is unavailable or malformed", async () => {
  await expect(
    loadPublishedShippingZones({
      async queryDocuments() {
        throw new Error("storage failure");
      },
    }),
  ).rejects.toThrow("Published shipping zones are unavailable.");

  await expect(
    loadPublishedShippingZones({
      async queryDocuments() {
        return {
          items: [
            storedZone("bad", {
              name: "Bad",
              locations: [{ type: "country", countryCode: "NGA" }],
            }),
          ],
          total: 1,
        };
      },
    }),
  ).rejects.toThrow("Published shipping-zone configuration is invalid.");
});
