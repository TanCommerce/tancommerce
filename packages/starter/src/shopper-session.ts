import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { TanCommerceOptions } from "tancommerce";

const name = "tancommerce-shopper";
const maxAgeSeconds = 30 * 24 * 60 * 60;
let developmentSecret: Uint8Array | undefined;
type ResolveShopperOwner = NonNullable<TanCommerceOptions["resolveCartOwner"]>;
let resolveHostShopperOwner: ResolveShopperOwner | undefined;
let hostOwnerCache = new WeakMap<Request, Promise<string | null>>();

/** Configure the host's authenticated shopper identity for this starter instance. */
export function configureShopperIdentity(resolveOwner?: ResolveShopperOwner) {
  resolveHostShopperOwner = resolveOwner;
  hostOwnerCache = new WeakMap();
}

async function hostShopperOwner(request: Request) {
  let pending = hostOwnerCache.get(request);
  if (!pending) {
    pending = Promise.resolve()
      .then(() => resolveHostShopperOwner?.(request) ?? null)
      .then((owner) => (owner?.trim() ? owner : null));
    hostOwnerCache.set(request, pending);
  }
  return pending;
}
function key() {
  const configured = process.env.TANCOMMERCE_SHOPPER_SECRET;
  return configured && configured.length >= 32
    ? configured
    : import.meta.env?.DEV
      ? (developmentSecret ??= randomBytes(32))
      : null;
}
function signature(payload: string, secret: string | Uint8Array) {
  return createHmac("sha256", secret).update(payload).digest();
}

export function shopperOwner(request: Request) {
  const token = request.headers
    .get("cookie")
    ?.match(
      /(?:^|;\s*)tancommerce-shopper=([A-Za-z0-9_-]{43})\.(\d{10})\.([A-Za-z0-9_-]{43})(?:;|$)/,
    );
  const secret = key();
  if (!token || !secret) {
    return null;
  }
  const age = Math.floor(Date.now() / 1000) - Number(token[2]);
  if (age < 0 || age >= maxAgeSeconds) {
    return null;
  }
  return timingSafeEqual(
    Buffer.from(token[3], "base64url"),
    signature(token[1] + "." + token[2], secret),
  )
    ? "guest:" + token[1]
    : null;
}

/** Resolve an authenticated host account first, then fall back to the signed guest session. */
export async function getShopperIdentity(request: Request) {
  const accountOwner = await hostShopperOwner(request);
  if (accountOwner) {
    return { owner: accountOwner, kind: "account" as const };
  }
  const guestOwner = shopperOwner(request);
  return guestOwner ? { owner: guestOwner, kind: "guest" as const } : null;
}

export async function getShopperOwner(request: Request) {
  return (await getShopperIdentity(request))?.owner ?? null;
}

export async function getShopperKind(request: Request) {
  return (await getShopperIdentity(request))?.kind;
}

export function createShopperCookie(request: Request) {
  if (shopperOwner(request)) {
    return null;
  }
  const secret = key();
  if (!secret) {
    return null;
  }
  const id = randomBytes(32).toString("base64url");
  const url = URL.parse(process.env.TANCOMMERCE_SITE_ORIGIN ?? "") ?? new URL(request.url);
  const secure = url.protocol === "https:";
  if (!secure && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
    return null;
  }
  const payload = id + "." + Math.floor(Date.now() / 1000);
  const token = `${name}=${payload}.${signature(payload, secret).toString("base64url")}`;
  return {
    token,
    header: `${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}${secure ? "; Secure" : ""}`,
  };
}
