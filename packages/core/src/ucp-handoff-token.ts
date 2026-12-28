import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { z } from "zod";

const identifier = z.string().min(1).max(256);
const origin = z.url().refine((value) => {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      url.pathname === "/" &&
      !url.search &&
      !url.hash
    );
  } catch {
    return false;
  }
});
const bindingSchema = z.strictObject({ store: identifier, owner: identifier, origin });
const payloadSchema = z.strictObject({
  checkoutId: identifier,
  expiresAt: z.int().positive().safe(),
});
const lifetimeMs = 5 * 60_000;

type Binding = z.infer<typeof bindingSchema>;

function associatedData(binding: Binding) {
  return Buffer.from(
    JSON.stringify([binding.store, binding.owner, new URL(binding.origin).origin]),
  );
}

/**
 * Issue a short-lived encrypted handoff token. The host supplies a dedicated
 * 32-byte secret and a verified shopper binding. Tokens do not authorize payment.
 */
export function createUcpHandoffToken(binding: Binding, checkoutId: string, secret: Uint8Array) {
  const scope = bindingSchema.safeParse(binding);
  if (!scope.success || !identifier.safeParse(checkoutId).success || secret.byteLength !== 32) {
    throw new Error("Invalid UCP handoff configuration.");
  }
  const expiresAt = Date.now() + lifetimeMs;
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", secret, iv);
  cipher.setAAD(associatedData(scope.data));
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify({ checkoutId, expiresAt }), "utf8"),
    cipher.final(),
  ]);
  return {
    token: Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString("base64url"),
    expiresAt: new Date(expiresAt).toISOString(),
  };
}

/** Verify the host's current shopper binding before opening a checkout. */
export function verifyUcpHandoffToken(binding: Binding, token: string, secret: Uint8Array) {
  const scope = bindingSchema.safeParse(binding);
  if (
    !scope.success ||
    secret.byteLength !== 32 ||
    token.length > 2048 ||
    !/^[A-Za-z0-9_-]+$/.test(token)
  ) {
    return null;
  }
  try {
    const bytes = Buffer.from(token, "base64url");
    if (bytes.length < 29 || bytes.toString("base64url") !== token) {
      return null;
    }
    const decipher = createDecipheriv("aes-256-gcm", secret, bytes.subarray(0, 12));
    decipher.setAAD(associatedData(scope.data));
    decipher.setAuthTag(bytes.subarray(12, 28));
    const plaintext = Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]);
    const payload = payloadSchema.safeParse(JSON.parse(plaintext.toString("utf8")));
    if (!payload.success || payload.data.expiresAt <= Date.now()) {
      return null;
    }
    return {
      checkoutId: payload.data.checkoutId,
      expiresAt: new Date(payload.data.expiresAt).toISOString(),
    };
  } catch {
    return null;
  }
}
