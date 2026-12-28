import {
  createCipheriv,
  createDecipheriv,
  createSecretKey,
  hkdfSync,
  randomBytes,
} from "node:crypto";

const subscriptionId = /^sub_[A-Za-z0-9]{1,128}$/;
const nonceSize = 12;
const tagSize = 16;

/** Keep Stripe IDs for skipped, unbound subscriptions out of account responses. */
export function stripeSubscriptionCursor(apiKey: string) {
  const key = createSecretKey(
    Buffer.from(hkdfSync("sha256", apiKey, "", "tancommerce-stripe-account-cursor-v1", 32)),
  );
  return {
    seal(id: string, scope: string) {
      if (!subscriptionId.test(id)) {
        return undefined;
      }
      const nonce = randomBytes(nonceSize);
      const cipher = createCipheriv("aes-256-gcm", key, nonce);
      cipher.setAAD(Buffer.from(scope));
      const encrypted = Buffer.concat([cipher.update(id, "utf8"), cipher.final()]);
      return Buffer.concat([nonce, cipher.getAuthTag(), encrypted]).toString("base64url");
    },
    open(value: string, scope: string) {
      if (!/^[A-Za-z0-9_-]{1,216}$/.test(value)) {
        return undefined;
      }
      const data = Buffer.from(value, "base64url");
      if (data.length <= nonceSize + tagSize || data.toString("base64url") !== value) {
        return undefined;
      }
      try {
        const nonce = data.subarray(0, nonceSize);
        const decipher = createDecipheriv("aes-256-gcm", key, nonce);
        decipher.setAAD(Buffer.from(scope));
        decipher.setAuthTag(data.subarray(nonceSize, nonceSize + tagSize));
        const decrypted = Buffer.concat([
          decipher.update(data.subarray(nonceSize + tagSize)),
          decipher.final(),
        ]).toString("utf8");
        return subscriptionId.test(decrypted) ? decrypted : undefined;
      } catch {
        return undefined;
      }
    },
  };
}
