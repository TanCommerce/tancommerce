import { z } from "zod";

const version = z.iso.date();
const name = z
  .string()
  .min(3)
  .max(200)
  .regex(/^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+$/);
const declaration = z.looseObject({
  version,
  spec: z.url(),
  schema: z.url(),
  extends: z.union([name, z.array(name).min(1).max(32)]).optional(),
});
const capabilities = z.record(name, z.array(declaration).min(1).max(32));
const profile = z.object({
  ucp: z.object({
    version,
    services: z.record(z.string(), z.unknown()),
    payment_handlers: z.record(z.string(), z.unknown()),
    capabilities: capabilities.optional(),
  }),
});

type Declaration = z.infer<typeof declaration>;

/**
 * Compute the version intersection and prune orphaned capability extensions.
 * Profiles must already be trusted and validated by the host. This helper does
 * not fetch profiles, resolve schemas, authenticate peers or enable routes.
 */
export function negotiateUcpCapabilities(
  business: unknown,
  platform: unknown,
  required: ReadonlyArray<string>,
) {
  const b = profile.safeParse(business);
  const p = profile.safeParse(platform);
  if (!b.success || !p.success || !required.every((item) => name.safeParse(item).success)) {
    return { status: "invalid_profile" } as const;
  }
  // This implementation supports one protocol version and no version aliases.
  if (b.data.ucp.version !== "2026-04-08" || p.data.ucp.version !== b.data.ucp.version) {
    return { status: "version_unsupported" } as const;
  }
  const businessCaps = b.data.ucp.capabilities ?? {};
  const platformCaps = p.data.ucp.capabilities ?? {};
  const active = new Map<string, Array<Declaration>>();
  for (const [key, entries] of Object.entries(businessCaps)) {
    const offered = new Set(platformCaps[key]?.map((entry) => entry.version));
    const versions = entries
      .filter((entry) => offered.has(entry.version))
      .map((entry) => entry.version);
    const selected = versions.sort().at(-1);
    if (selected) {
      active.set(
        key,
        entries.filter((entry) => entry.version === selected),
      );
    }
  }
  // Remove orphaned extensions repeatedly, including transitive dependencies.
  let changed = true;
  while (changed) {
    changed = false;
    for (const [key, entries] of active) {
      const retained = entries.filter((entry) => {
        if (!entry.extends) {
          return true;
        }
        const parents = Array.isArray(entry.extends) ? entry.extends : [entry.extends];
        return parents.some((parent) => active.has(parent));
      });
      if (retained.length !== entries.length) {
        changed = true;
        if (retained.length) {
          active.set(key, retained);
        } else {
          active.delete(key);
        }
      }
    }
  }
  if (active.size === 0 || !required.every((item) => active.has(item))) {
    return { status: "capabilities_incompatible" } as const;
  }
  return {
    status: "negotiated",
    version: b.data.ucp.version,
    capabilities: Object.fromEntries(active),
  } as const;
}
