import { CmsError } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import type { ResolveCartOwner, TanCommerceOptions } from "./types.ts";

/** Resolve an account identity through the host before accessing private commerce data. */
export async function requireAccountShopper(
  context: CmsOpContext,
  resolveOwner: ResolveCartOwner,
  resolveKind: TanCommerceOptions["resolveShopperKind"],
) {
  const { request, session, actor } = context;
  if (!request || !["api", "human"].includes(actor) || session.agent || session.scope?.apiKeyId) {
    throw new CmsError("A signed-in shopper session is required.", "UNAUTHORIZED");
  }
  if (!resolveKind) {
    throw new CmsError("Account shopper identity is not configured.", "NOT_CONFIGURED");
  }
  let kind: Awaited<ReturnType<NonNullable<typeof resolveKind>>>;
  try {
    kind = await resolveKind(request);
  } catch {
    throw new CmsError("Shopper identity is unavailable.", "INTERNAL");
  }
  if (kind !== "account") {
    throw new CmsError("A signed-in shopper account is required.", "UNAUTHORIZED");
  }
  let owner: string | null;
  try {
    owner = await resolveOwner(request);
  } catch {
    throw new CmsError("Shopper identity is unavailable.", "INTERNAL");
  }
  if (!owner?.trim()) {
    throw new CmsError("A signed-in shopper session is required.", "UNAUTHORIZED");
  }
  return { owner, request };
}
