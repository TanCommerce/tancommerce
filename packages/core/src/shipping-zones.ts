import { CmsError } from "@tanstack/cms-core";
import { getStorage } from "@tanstack/cms-core/server";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { shippingZoneCollection } from "./collections/index.ts";
import { matchesPostcodeRule } from "./postcode-matching.ts";
import { shippingContinentForCountryCode } from "./shipping-zone-continents.ts";
import { shippingCityKey, shippingZoneConfigurationSchema } from "./shipping-zone-schema.ts";
import type { ShippingZoneConfiguration } from "./shipping-zone-schema.ts";

export type ShippingZoneCandidate = ShippingZoneConfiguration & {
  id: string;
  name: string;
};

export type ShippingZoneDestination = Readonly<{
  country: string;
  region?: string;
  postcode?: string;
  city?: string;
}>;

const shippingZoneDocumentSchema = z.object({
  name: z.string().trim().min(1).max(256),
  ...shippingZoneConfigurationSchema.shape,
});

function invalidShippingConfiguration() {
  return new CmsError("Shipping-zone configuration is invalid.", "CONFLICT", {
    reason: "SHIPPING_ZONE_CONFIGURATION_INVALID",
  });
}

function unavailableShippingConfiguration() {
  return new CmsError("Shipping zones are unavailable.", "INTERNAL", {
    reason: "SHIPPING_ZONE_CONFIGURATION_UNAVAILABLE",
  });
}

/** Adapt one saved CMS zone document to the pure resolver contract. */
export function shippingZoneCandidateFromDocument(id: string, doc: unknown): ShippingZoneCandidate {
  const parsed = shippingZoneDocumentSchema.safeParse(doc);
  if (!id.trim() || !parsed.success) {
    throw invalidShippingConfiguration();
  }
  return { id, ...parsed.data };
}

const SHIPPING_ZONE_PAGE_SIZE = 100;

/** Load saved, non-deleted shipping zones through server-side CMS storage. */
export async function loadShippingZones(
  storage?: Pick<StorageOps, "queryDocuments">,
): Promise<Array<ShippingZoneCandidate>> {
  let source: Pick<StorageOps, "queryDocuments">;
  try {
    source = storage ?? (await getStorage());
  } catch {
    throw unavailableShippingConfiguration();
  }

  const zones: Array<ShippingZoneCandidate> = [];
  let offset = 0;
  while (true) {
    let page: Awaited<ReturnType<StorageOps["queryDocuments"]>>;
    try {
      page = await source.queryDocuments({
        collections: [shippingZoneCollection.name],
        publishedOnly: false,
        sort: { field: "id", dir: "asc" },
        limit: SHIPPING_ZONE_PAGE_SIZE,
        offset,
      });
    } catch {
      throw unavailableShippingConfiguration();
    }

    for (const row of page.items) {
      if (row.deletedAt) {
        continue;
      }
      zones.push(shippingZoneCandidateFromDocument(row.id, row.doc));
    }

    offset += page.items.length;
    if (page.items.length === 0 || offset >= page.total) {
      break;
    }
  }

  return zones;
}

function normalize(value: string | undefined) {
  return value?.trim().toUpperCase() ?? "";
}

function zoneGeographyMatches(zone: ShippingZoneCandidate, destination: ShippingZoneDestination) {
  const country = normalize(destination.country);
  const region = normalize(destination.region);
  if (!country || !/^[A-Z]{2}$/.test(country)) {
    return false;
  }

  return zone.locations.some((location) => {
    switch (location.type) {
      case "country":
        return location.countryCode === country;
      case "region":
        return location.countryCode === country && location.regionCode === region;
      case "continent":
        return shippingContinentForCountryCode(country) === location.continentCode;
    }
    return false;
  });
}

function zoneMatches(zone: ShippingZoneCandidate, destination: ShippingZoneDestination) {
  const country = normalize(destination.country);
  if (!zoneGeographyMatches(zone, destination)) {
    return false;
  }
  if (zone.cities?.length) {
    const city = shippingCityKey(destination.city ?? "");
    if (!city || !zone.cities.some((rule) => shippingCityKey(rule) === city)) {
      return false;
    }
  }
  if (zone.postcodes.length === 0) {
    return true;
  }
  if (!destination.postcode?.trim()) {
    return false;
  }
  return zone.postcodes.some((rule) => matchesPostcodeRule(destination.postcode!, rule, country));
}

/**
 * Resolve the first matching country/region/postcode/city zone. A zone with no locations is the
 * Rest-of-world fallback and is used only after configured zones fail to match. The destination
 * must already reflect the host's shipping-address policy.
 */
export function matchingShippingZones(input: {
  zones: ReadonlyArray<ShippingZoneCandidate>;
  destination: ShippingZoneDestination;
}): Array<Pick<ShippingZoneCandidate, "id" | "name">> {
  if (!Array.isArray(input.zones)) {
    throw new TypeError("Shipping zones must be provided as an array");
  }
  const candidates = input.zones as ReadonlyArray<ShippingZoneCandidate>;
  if (typeof input.destination !== "object" || input.destination === null) {
    throw new TypeError("Shipping destination must be provided");
  }
  if (typeof input.destination.country !== "string") {
    throw new TypeError("Shipping destination must include a country code");
  }
  for (const field of ["region", "postcode", "city"] as const) {
    if (input.destination[field] !== undefined && typeof input.destination[field] !== "string") {
      throw new TypeError(`Shipping destination ${field} must be a string`);
    }
  }

  const ids = new Set<string>();
  const parsed = candidates.map((candidate) => {
    const zone = shippingZoneCandidateFromDocument(candidate.id, candidate);
    if (ids.has(zone.id)) {
      throw invalidShippingConfiguration();
    }
    ids.add(zone.id);
    return zone;
  });
  const ordered = parsed.toSorted((left, right) => {
    if (left.order !== right.order) {
      return left.order - right.order;
    }
    return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
  });
  const specific = ordered.filter((zone) => zone.locations.length > 0);
  const fallbackZones = ordered.filter((zone) => zone.locations.length === 0);
  if (
    fallbackZones.some((zone) => zone.postcodes.length > 0 || zone.cities?.length) ||
    fallbackZones.length > 1
  ) {
    throw invalidShippingConfiguration();
  }

  const country = normalize(input.destination.country);
  if (!country || !/^[A-Z]{2}$/.test(country)) {
    return [];
  }
  return [...specific.filter((zone) => zoneMatches(zone, input.destination)), ...fallbackZones].map(
    ({ id, name }) => ({ id, name }),
  );
}

export function resolveShippingZone(input: Parameters<typeof matchingShippingZones>[0]) {
  return matchingShippingZones(input)[0] ?? null;
}

/** Return only shopper-facing area names for the supplied geography. */
export async function loadShippingZoneCities(destination: ShippingZoneDestination) {
  const cities = new Map<string, string>();
  const { postcode } = destination;
  for (const zone of await loadShippingZones()) {
    if (!zoneGeographyMatches(zone, destination)) {
      continue;
    }
    if (
      postcode &&
      zone.postcodes.length &&
      !zone.postcodes.some((rule) =>
        matchesPostcodeRule(postcode, rule, normalize(destination.country)),
      )
    ) {
      continue;
    }
    for (const city of zone.cities ?? []) {
      const key = shippingCityKey(city);
      if (!cities.has(key)) {
        cities.set(key, city);
      }
      if (cities.size === 200) {
        return [...cities.values()].toSorted();
      }
    }
  }
  return [...cities.values()].toSorted();
}
