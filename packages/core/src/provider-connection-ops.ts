import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import { z } from "zod";
import type { ProviderConnectionChecksConfig } from "./types.ts";

const providerId = z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/);

function staffContext(ctx: CmsOpContext) {
  const { request, session } = ctx;
  if (
    !request ||
    !["api", "human"].includes(ctx.actor) ||
    !session.isAuthenticated ||
    !session.user ||
    !session.role ||
    session.agent ||
    session.scope?.apiKeyId ||
    session.scope?.collections
  ) {
    throw new CmsError("Provider diagnostics access is required.", "FORBIDDEN");
  }
  return { request, session };
}

/** Read-only credential probes that require an explicit host staff grant per provider. */
export function providerConnectionOps(config: ProviderConnectionChecksConfig) {
  const checks = new Map<string, (typeof config.checks)[number]>();
  for (const check of config.checks) {
    if (
      !providerId.safeParse(check.providerId).success ||
      !check.label.trim() ||
      check.label.length > 100 ||
      typeof check.checkConnection !== "function" ||
      checks.has(check.providerId)
    ) {
      throw new Error("Invalid payment provider connection check configuration.");
    }
    checks.set(check.providerId, check);
  }
  if (typeof config.authorize !== "function") {
    throw new Error("Provider diagnostics authorization is required.");
  }

  return [
    defineOp({
      name: "tancommerceListPaymentProviderConnections",
      method: "GET",
      access: "public",
      description: "List payment providers available to the current staff diagnostics grant.",
      input: z.strictObject({}),
      async run(_input, ctx) {
        const { request, session } = staffContext(ctx);
        const available: Array<{ providerId: string; label: string }> = [];
        for (const check of checks.values()) {
          let allowed: boolean;
          try {
            allowed = await config.authorize({ session, request, providerId: check.providerId });
          } catch {
            throw new CmsError("Provider diagnostics authorization is unavailable.", "INTERNAL");
          }
          if (allowed) {
            available.push({ providerId: check.providerId, label: check.label });
          }
        }
        return available;
      },
    }),
    defineOp({
      name: "tancommerceCheckPaymentProviderConnection",
      method: "GET",
      access: "public",
      description: "Run an authorized read-only payment provider credential check.",
      input: z.strictObject({ providerId }),
      async run(input, ctx) {
        const { request, session } = staffContext(ctx);
        const check = checks.get(input.providerId);
        if (!check) {
          throw new CmsError("Provider diagnostics access is required.", "FORBIDDEN");
        }
        let allowed: boolean;
        try {
          allowed = await config.authorize({ session, request, providerId: input.providerId });
        } catch {
          throw new CmsError("Provider diagnostics authorization is unavailable.", "INTERNAL");
        }
        if (!allowed) {
          throw new CmsError("Provider diagnostics access is required.", "FORBIDDEN");
        }
        try {
          const result = await check.checkConnection();
          if (result?.status !== "authenticated") {
            throw new Error("Invalid provider connection check result");
          }
        } catch {
          throw new CmsError("Provider connection could not be verified.", "INTERNAL");
        }
        return { providerId: check.providerId, label: check.label, status: "authenticated" };
      },
    }),
  ] as const;
}
