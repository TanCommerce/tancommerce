import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, lstatSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute } from "node:path";
import {
  createStripeOnboardingLinkOnce,
  createStripeRecipientForOnboardingOnce,
  verifyStripeRecipientOnboardingEvidence,
} from "tancommerce/payment-provider";
import { z } from "zod";

// This creates persistent Stripe test accounts and links. Use a private directory.
const path = process.argv[2];
const secretKey = process.env.STRIPE_SECRET_KEY ?? "";
if (
  process.env.TANCOMMERCE_STRIPE_ONBOARDING_SANDBOX !== "1" ||
  !/^sk_test_[A-Za-z0-9]+$/.test(secretKey) ||
  !path ||
  !isAbsolute(path)
) {
  throw new Error("Explicit sandbox opt-in, a test key and an absolute intent path are required.");
}
const directory = statSync(dirname(path));
if ((directory.mode & 0o077) !== 0 || (process.getuid && directory.uid !== process.getuid())) {
  throw new Error("The intent directory must be private and owned by the current user.");
}
const platformResponse = await fetch("https://api.stripe.com/v1/account", {
  headers: { authorization: "Bearer " + secretKey },
  redirect: "error",
});
const platform = z
  .object({ id: z.string().regex(/^acct_[A-Za-z0-9]+$/) })
  .parse(await platformResponse.json());
if (!platformResponse.ok) {
  throw new Error("Stripe platform lookup failed.");
}

const intentSchema = z.object({
  account: z.string().regex(/^acct_[A-Za-z0-9]+$/),
  sellerSubject: z.string().min(1),
  contactEmail: z.email().max(254),
  challengeToken: z.string().regex(/^[a-f0-9]{64}$/),
  accountRequestId: z.uuid(),
  requestExpiresAt: z.int(),
  recipientId: z
    .string()
    .regex(/^acct_[A-Za-z0-9]+$/)
    .optional(),
  linkRequestId: z.uuid().optional(),
});
type Intent = z.infer<typeof intentSchema>;
function persist(intent: Intent) {
  const temporary = path + "." + randomUUID();
  writeFileSync(temporary, JSON.stringify(intent), { mode: 0o600, flag: "wx" });
  renameSync(temporary, path);
}

let intent: Intent;
if (existsSync(path)) {
  const file = lstatSync(path);
  if (
    !file.isFile() ||
    (file.mode & 0o077) !== 0 ||
    (process.getuid && file.uid !== process.getuid())
  ) {
    throw new Error("The intent must be a private regular file owned by the current user.");
  }
  intent = intentSchema.parse(JSON.parse(readFileSync(path, "utf8")));
} else {
  intent = {
    account: platform.id,
    sellerSubject: "sandbox-" + randomUUID(),
    contactEmail: "sandbox-" + randomUUID() + "@example.com",
    challengeToken: randomBytes(32).toString("hex"),
    accountRequestId: randomUUID(),
    requestExpiresAt: Date.now() + 600_000,
  };
  writeFileSync(path, JSON.stringify(intent), { mode: 0o600, flag: "wx" });
}
if (intent.account !== platform.id || intent.requestExpiresAt <= Date.now()) {
  throw new Error(
    "The persisted intent is expired or belongs to a different platform. Reconcile it manually.",
  );
}

const common = {
  scope: {
    marketplace: "tancommerce-sandbox-acceptance",
    account: platform.id,
    environment: "test" as const,
  },
  secretKey,
  sellerSubject: intent.sellerSubject,
  challengeToken: intent.challengeToken,
  accountRequestId: intent.accountRequestId,
  country: "US",
  currency: "USD",
};
const input = {
  ...common,
  contactEmail: intent.contactEmail,
  requestExpiresAt: intent.requestExpiresAt,
  dashboard: "express" as const,
  feesCollector: "application" as const,
  lossesCollector: "application" as const,
};
const created = await createStripeRecipientForOnboardingOnce(input);
process.stdout.write("recipient_creation=" + created.status + "\n");
if (created.status !== "created") {
  throw new Error("Keep this intent for reconciliation.");
}
if (intent.recipientId && intent.recipientId !== created.recipientId) {
  throw new Error("The provider returned a different recipient.");
}
intent = { ...intent, recipientId: created.recipientId };
persist(intent);
const proof = await verifyStripeRecipientOnboardingEvidence({
  ...common,
  recipientId: created.recipientId,
});
const wrongSeller = await verifyStripeRecipientOnboardingEvidence({
  ...common,
  sellerSubject: "different-seller",
  recipientId: created.recipientId,
});
process.stdout.write("transfer_capability=" + created.transferCapability + "\n");
process.stdout.write(
  "bound_evidence=" + Boolean(proof) + ",wrong_seller_rejected=" + !wrongSeller + "\n",
);
if (!proof || wrongSeller) {
  throw new Error("Recipient binding verification failed.");
}

const linkRequestId = intent.linkRequestId ?? randomUUID();
intent = { ...intent, linkRequestId };
persist(intent);
const origin = "https://sandbox.example.test";
const link = await createStripeOnboardingLinkOnce({
  scope: common.scope,
  secretKey,
  recipientId: created.recipientId,
  token: intent.challengeToken,
  linkRequestId,
  allowedOrigins: [origin],
  returnUrl: origin + "/return?state=" + intent.challengeToken,
  refreshUrl: origin + "/refresh?state=" + intent.challengeToken,
});
process.stdout.write("link_creation=" + link.status + "\n");
if (link.status !== "created") {
  throw new Error("Keep the link intent for reconciliation.");
}
