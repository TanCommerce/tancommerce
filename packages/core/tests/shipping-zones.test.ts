import { expect, it } from "vite-plus/test";
import type { IndexedDocumentRecord, StorageOps } from "@tanstack/cms-core/storage";
import { loadShippingZones, resolveShippingZone } from "../src/index.ts";
import type { ShippingZoneCandidate } from "../src/index.ts";
import { shippingZoneCollection } from "../src/collections/index.ts";
import { shippingZoneCandidateFromDocument } from "../src/shipping-zones.ts";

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

it("matches WooCommerce 11.3.2 continent membership and first matching zone order", () => {
  const zones = [
    zone("africa", {
      order: 10,
      locations: [{ type: "continent", continentCode: "AF" }],
    }),
    zone("north-america", {
      order: 20,
      locations: [{ type: "continent", continentCode: "NA" }],
    }),
    zone("oceania", {
      order: 30,
      locations: [{ type: "continent", continentCode: "OC" }],
    }),
    zone("asia", {
      order: 40,
      locations: [{ type: "continent", continentCode: "AS" }],
    }),
    zone("europe", {
      order: 50,
      locations: [{ type: "continent", continentCode: "EU" }],
    }),
    zone("antarctica", {
      order: 60,
      locations: [{ type: "continent", continentCode: "AN" }],
    }),
    zone("south-america", {
      order: 70,
      locations: [{ type: "continent", continentCode: "SA" }],
    }),
  ];

  expect(resolveShippingZone({ zones, destination: { country: "NG" } })).toEqual({
    id: "africa",
    name: "africa",
  });
  expect(resolveShippingZone({ zones, destination: { country: "us" } })).toEqual({
    id: "north-america",
    name: "north-america",
  });
  expect(resolveShippingZone({ zones, destination: { country: "NZ" } })).toEqual({
    id: "oceania",
    name: "oceania",
  });
  // Cyprus is assigned to Asia in the pinned WooCommerce 11.3.2 country mapping.
  expect(resolveShippingZone({ zones, destination: { country: "CY" } })).toEqual({
    id: "asia",
    name: "asia",
  });
  expect(resolveShippingZone({ zones, destination: { country: "DE" } })).toEqual({
    id: "europe",
    name: "europe",
  });
  expect(resolveShippingZone({ zones, destination: { country: "AQ" } })).toEqual({
    id: "antarctica",
    name: "antarctica",
  });
  expect(resolveShippingZone({ zones, destination: { country: "BR" } })).toEqual({
    id: "south-america",
    name: "south-america",
  });
  expect(resolveShippingZone({ zones, destination: { country: "ZZ" } })).toBeNull();
  expect(
    resolveShippingZone({
      zones: [...zones, zone("world", { order: 99 })],
      destination: { country: "ZZ" },
    }),
  ).toEqual({ id: "world", name: "world" });

  expect(
    resolveShippingZone({
      zones: [
        zone("country-override", {
          order: 1,
          locations: [{ type: "country", countryCode: "NG" }],
        }),
        zone("continent-match", {
          order: 2,
          locations: [{ type: "continent", continentCode: "AF" }],
        }),
      ],
      destination: { country: "NG" },
    }),
  ).toEqual({ id: "country-override", name: "country-override" });
});

it("applies postcode limits to continent zones and rejects unsupported continent codes", () => {
  expect(
    resolveShippingZone({
      zones: [
        zone("africa-postcode", {
          locations: [{ type: "continent", continentCode: "AF" }],
          postcodes: ["10*"],
        }),
        zone("world", { order: 99 }),
      ],
      destination: { country: "NG", postcode: "10101" },
    }),
  ).toEqual({ id: "africa-postcode", name: "africa-postcode" });

  expect(
    shippingZoneCandidateFromDocument("normalized", {
      name: "Normalized",
      order: 0,
      locations: [{ type: "continent", continentCode: " af " }],
      postcodes: [],
    }).locations,
  ).toEqual([{ type: "continent", continentCode: "AF" }]);

  expect(() =>
    shippingZoneCandidateFromDocument("invalid", {
      name: "Invalid",
      order: 0,
      locations: [{ type: "continent", continentCode: "ZZ" }],
      postcodes: [],
    }),
  ).toThrow("Shipping-zone configuration is invalid.");
});

it("rejects ambiguous fallback zones, duplicate IDs and invalid zone configuration", () => {
  expect(() =>
    resolveShippingZone({
      zones: [zone("world-a"), zone("world-b")],
      destination: { country: "NG" },
    }),
  ).toThrow("Shipping-zone configuration is invalid.");
  expect(() =>
    resolveShippingZone({
      zones: [zone("same"), zone("same", { order: 1 })],
      destination: { country: "NG" },
    }),
  ).toThrow("Shipping-zone configuration is invalid.");
  expect(() =>
    resolveShippingZone({
      zones: [zone("bad", { postcodes: ["10*1"] })],
      destination: { country: "NG" },
    }),
  ).toThrow("Shipping-zone configuration is invalid.");
});

it("loads saved private zones regardless of publication state, filters deletions, and pages results", async () => {
  const rows = Array.from({ length: 102 }, (_, index) => {
    const id = `zone-${String(index).padStart(3, "0")}`;
    return storedZone(id, { name: id, order: index, locations: [], postcodes: [] });
  });
  rows.push(
    storedZone("private-config", { name: "Private config", locations: [] }, { published: false }),
    storedZone("deleted", { name: "Deleted", locations: [] }, { deletedAt: "2026-12-16" }),
  );
  const requests: Array<{ limit?: number; offset?: number; publishedOnly?: boolean }> = [];
  const storage: Pick<StorageOps, "queryDocuments"> = {
    async queryDocuments(query) {
      requests.push(query);
      const eligible = rows.filter((row) => !row.deletedAt);
      const offset = query.offset ?? 0;
      const limit = query.limit ?? eligible.length;
      return { items: eligible.slice(offset, offset + limit), total: eligible.length };
    },
  };

  const zones = await loadShippingZones(storage);
  expect(zones).toHaveLength(103);
  expect(zones.some((candidate) => candidate.id === "private-config")).toBe(true);
  expect(zones.some((candidate) => candidate.id === "deleted")).toBe(false);
  expect(
    requests.map(({ offset, limit, publishedOnly }) => [offset, limit, publishedOnly]),
  ).toEqual([
    [0, 100, false],
    [100, 100, false],
  ]);
});

it("fails closed when published zone storage is unavailable or malformed", async () => {
  await expect(
    loadShippingZones({
      async queryDocuments() {
        throw new Error("storage failure");
      },
    }),
  ).rejects.toThrow("Shipping zones are unavailable.");

  await expect(
    loadShippingZones({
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
  ).rejects.toThrow("Shipping-zone configuration is invalid.");
});

it("requires the configured city, region and postcode together and rejects city-only fallback zones", () => {
  const city = shippingZoneCandidateFromDocument("city", {
    name: "City",
    locations: [{ type: "region", countryCode: "ES", regionCode: "MA" }],
    postcodes: ["290*"],
    cities: ["Málaga"],
  });
  const world = zone("world");
  const zones = [city, world];
  const destination = { country: "ES", region: "MA", postcode: "29001", city: "malaga" };
  expect(resolveShippingZone({ zones, destination })?.id).toBe("city");
  for (const changed of [{ city: undefined }, { region: "CA" }, { postcode: "18001" }]) {
    expect(resolveShippingZone({ zones, destination: { ...destination, ...changed } })?.id).toBe(
      "world",
    );
  }
  expect(() =>
    resolveShippingZone({
      zones: [{ ...world, cities: ["Málaga"] }],
      destination,
    }),
  ).toThrow("Shipping-zone configuration is invalid.");
});

it("breaks equal priority by matched address specificity and keeps explicit merchant order", () => {
  const country = zone("a-country", { locations: [{ type: "country", countryCode: "ES" }] });
  const continent = zone("a-continent", {
    locations: [{ type: "continent", continentCode: "EU" }],
  });
  const region = zone("b-region", {
    locations: [
      { type: "region", countryCode: "ES", regionCode: "MA" },
      { type: "country", countryCode: "ES" },
    ],
  });
  const postcode = zone("c-postcode", { ...country, postcodes: ["290*"] });
  const city = { ...zone("z-city", country), cities: ["Málaga Centro"] };
  const alternateCity = { ...city, id: "y-city", name: "Earlier ID" };
  const world = zone("world");
  const zones = [world, city, postcode, region, country, continent, alternateCity];
  const destination = { country: "ES", region: "MA", postcode: "29001", city: "  malaga centro " };

  expect(resolveShippingZone({ zones, destination })?.id).toBe("y-city");
  expect(
    resolveShippingZone({ zones, destination: { ...destination, city: "Marbella" } })?.id,
  ).toBe("c-postcode");
  expect(
    resolveShippingZone({
      zones,
      destination: { ...destination, city: "Marbella", postcode: "18001" },
    })?.id,
  ).toBe("b-region");
  expect(resolveShippingZone({ zones, destination: { country: "ES", region: "CA" } })?.id).toBe(
    "a-country",
  );
  expect(resolveShippingZone({ zones, destination: { country: "FR" } })?.id).toBe("a-continent");
  expect(resolveShippingZone({ zones, destination: { country: "US" } })?.id).toBe("world");
  expect(
    resolveShippingZone({
      zones: [
        { ...country, order: 0 },
        { ...city, order: 1 },
      ],
      destination,
    })?.id,
  ).toBe("a-country");
});
