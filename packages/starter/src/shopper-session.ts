import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const name = "tancommerce-shopper";
const maxAgeSeconds = 30 * 24 * 60 * 60;
let developmentSecret: Uint8Array | undefined;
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
