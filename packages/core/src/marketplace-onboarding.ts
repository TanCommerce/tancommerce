import { matchesMarketplaceQuoteTax } from "./marketplace-allocation.ts";
import { createHash, randomBytes } from "node:crypto";
import { defineEventHandler } from "@tanstack/cms-core";
import { commitDocument, systemContext } from "@tanstack/cms-core/server";
import { z } from "zod";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { getCheckoutStorage, readReservation } from "./checkout-store.ts";
import {
  checkoutAttemptCollection,
  marketplaceOnboardingChallengeCollection,
  marketplaceSellerAccountCollection,
} from "./collections/index.ts";
import { validatePaymentProviderScope } from "./payment-provider/registry.ts";
import { inspectStripeRecipient } from "./payment-provider/stripe-recipient.ts";
import { validateMarketplaceAllocationSnapshot } from "./marketplace-refund-allocation.ts";
import { hasProviderIdentity } from "./payment-provider/stripe-identity.ts";
import { appendMarketplaceAudit } from "./marketplace-audit.ts";

import { getMailAdapter, noopMailAdapter } from "./mail.ts";
import { orderEmailBody } from "./customer-order-email.ts";
import type { MarketplaceOnboardingConfig } from "./types.ts";

const context = systemContext("bind provider-authenticated seller onboarding");
const id = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim());
const providerId = z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/);
const scopeSchema = z.strictObject({
  marketplace: id,
  account: id,
  environment: z.enum(["test", "live"]),
});
const identitySchema = z.strictObject({
  scope: scopeSchema,
  providerId,
  sellerId: id,
  sellerSubject: id,
  currency: z.string().regex(/^[A-Z]{3}$/),
});
const beginSchema = identitySchema.extend({
  actor: id,
  expiresInMs: z.int().min(60_000).max(900_000),
});
const stateSchema = z.strictObject({
  scope: scopeSchema,
  providerId,
  sellerId: id,
  subjectHash: z.hash("sha256"),
  currency: z.string().regex(/^[A-Z]{3}$/),
  actor: id,
  expiresAt: z.int().positive(),
  consumed: z.boolean(),
});
const proofSchema = z.strictObject({
  providerAccountRef: z.string().regex(/^[a-zA-Z0-9_.:-]{1,256}$/),
  country: z.string().regex(/^[A-Z]{2}$/),
  currency: z.string().regex(/^[A-Z]{3}$/),
  proofId: id,
});
const associationSchema = z.strictObject({
  kind: z.enum(["seller", "account"]),
  scope: scopeSchema,
  providerId,
  sellerId: id,
  subjectHash: z.hash("sha256"),
  providerAccountRef: z.string().regex(/^[a-zA-Z0-9_.:-]{1,256}$/),
  country: z.string().regex(/^[A-Z]{2}$/),
  currency: z.string().regex(/^[A-Z]{3}$/),
  proofHash: z.hash("sha256"),
  checkedAt: z.int().positive(),
  eligibility: z.enum(["unchecked", "capability_active", "restricted", "unavailable"]),
  capabilityCheckedAt: z.int().positive().optional(),
  actor: id,
});
type Identity = z.input<typeof identitySchema>;
type VerifiedEvidence = z.input<typeof proofSchema>;

function hash(value: string) {
  return createHash("sha256").update(value).digest("hex");
}
function contextOf(identity: Identity) {
  const input = identitySchema.parse(identity);
  const scope = validatePaymentProviderScope(input.scope);
  return { ...input, scope, subjectHash: hash(input.sellerSubject) };
}
function challengeId(token: string) {
  return `onboarding-${hash(token)}`;
}
function sellerAssociationKey(
  identity: Pick<ReturnType<typeof contextOf>, "providerId" | "scope" | "sellerId" | "currency">,
) {
  return `seller-${hash(JSON.stringify([identity.providerId, identity.scope.marketplace, identity.scope.account, identity.scope.environment, identity.sellerId, identity.currency]))}`;
}
function accountAssociationKey(
  identity: {
    providerId: string;
    scope: Pick<ReturnType<typeof contextOf>["scope"], "account" | "environment">;
  },
  account: string,
) {
  return `account-${hash(JSON.stringify([identity.providerId, identity.scope.account, identity.scope.environment, account]))}`;
}
function matches(state: z.infer<typeof stateSchema>, identity: ReturnType<typeof contextOf>) {
  return (
    !state.consumed &&
    state.expiresAt > Date.now() &&
    state.providerId === identity.providerId &&
    state.sellerId === identity.sellerId &&
    state.subjectHash === identity.subjectHash &&
    state.currency === identity.currency &&
    state.scope.marketplace === identity.scope.marketplace &&
    state.scope.account === identity.scope.account &&
    state.scope.environment === identity.scope.environment
  );
}

/** Internal: actor authorization and verified seller identity must come from the host. */
export async function beginSellerOnboarding(
  value: z.input<typeof beginSchema>,
  transaction?: StorageOps,
) {
  const input = beginSchema.parse(value);
  const identity = contextOf({
    scope: input.scope,
    providerId: input.providerId,
    sellerId: input.sellerId,
    sellerSubject: input.sellerSubject,
    currency: input.currency,
  });
  const token = randomBytes(32).toString("hex");
  const expiresAt = Date.now() + input.expiresInMs;
  const state = {
    scope: identity.scope,
    providerId: identity.providerId,
    sellerId: identity.sellerId,
    subjectHash: identity.subjectHash,
    currency: identity.currency,
    actor: input.actor,
    expiresAt,
    consumed: false,
  };
  const storage = await getCheckoutStorage();
  const apply = async (tx: StorageOps) => {
    const existing = await tx.getDocument(
      marketplaceOnboardingChallengeCollection.name,
      challengeId(token),
    );
    if (existing) {
      throw new Error("Onboarding challenge collision");
    }
    await commitDocument(
      marketplaceOnboardingChallengeCollection.name,
      challengeId(token),
      { state, published: false },
      {
        ctx: context,
        actor: "tancommerce-onboarding",
        expectedRevision: 0,
        expectedPendingVersion: 0,
      },
    );
    await appendMarketplaceAudit(
      tx,
      {
        marketplaceId: identity.scope.marketplace,
        actor: input.actor,
        action: "marketplace.seller.onboarding_started",
        outcome: "success",
        targetType: "seller",
        targetId: identity.sellerId,
        sellerId: identity.sellerId,
        at: Date.now(),
      },
      `onboarding-start:${hash(token)}`,
    );
  };
  if (transaction) {
    await apply(transaction);
  } else {
    await storage.transaction(apply);
  }
  return { token, expiresAt };
}

/**
 * Internal only. `verify` MUST authenticate provider evidence and bind its state, platform,
 * environment, seller and host-verified subject. A staff assertion or supplied account ID is not
 * a verifier. Until provider-specific verifiers are implemented, no association enables payment.
 */
export async function completeSellerOnboarding(
  value: Identity & {
    token: string;
    verify: (input: Identity & { token: string }) => Promise<VerifiedEvidence | null>;
    expectedActor?: string;
    authorizeCommit?: (transaction: StorageOps) => Promise<boolean>;
  },
): Promise<
  | { status: "invalid" | "unavailable" | "conflict" }
  | { status: "associated"; sellerId: string; eligibility: "unchecked" }
> {
  let identity: ReturnType<typeof contextOf>;
  try {
    identity = contextOf({
      scope: value.scope,
      providerId: value.providerId,
      sellerId: value.sellerId,
      sellerSubject: value.sellerSubject,
      currency: value.currency,
    });
  } catch {
    return { status: "invalid" };
  }
  const token = value.token;
  const expectedActor = value.expectedActor;
  const authorizeCommit = value.authorizeCommit;
  if (
    typeof token !== "string" ||
    !/^[a-f0-9]{64}$/.test(token) ||
    typeof value.verify !== "function"
  ) {
    return { status: "invalid" };
  }
  const storage = await getCheckoutStorage();
  const challenge = await storage.getDocument(
    marketplaceOnboardingChallengeCollection.name,
    challengeId(token),
  );
  const initial = stateSchema.safeParse(challenge?.doc.state);
  if (
    !challenge ||
    challenge.deletedAt ||
    !initial.success ||
    !matches(initial.data, identity) ||
    (expectedActor !== undefined && initial.data.actor !== expectedActor)
  ) {
    return { status: "invalid" };
  }
  let raw: VerifiedEvidence | null;
  try {
    raw = await value.verify({
      scope: { ...identity.scope },
      providerId: identity.providerId,
      sellerId: identity.sellerId,
      sellerSubject: identity.sellerSubject,
      currency: identity.currency,
      token,
    });
  } catch {
    return { status: "unavailable" };
  }
  const proof = proofSchema.safeParse(raw);
  if (!proof.success || proof.data.currency !== identity.currency) {
    return { status: "invalid" };
  }
  const sellerKey = sellerAssociationKey(identity);
  const accountKey = accountAssociationKey(identity, proof.data.providerAccountRef);
  return storage.transaction(async (tx) => {
    // Match begin's lock order: host grants first, then the challenge and association indexes.
    if (authorizeCommit) {
      try {
        if ((await authorizeCommit(tx)) !== true) {
          return { status: "unavailable" as const };
        }
      } catch {
        return { status: "unavailable" as const };
      }
    }
    const row = await tx.getDocument(
      marketplaceOnboardingChallengeCollection.name,
      challengeId(token),
    );
    const current = stateSchema.safeParse(row?.doc.state);
    if (
      !row ||
      row.deletedAt ||
      !current.success ||
      !matches(current.data, identity) ||
      JSON.stringify(current.data) !== JSON.stringify(initial.data)
    ) {
      return { status: "invalid" as const };
    }
    const existing = await tx.getDocuments(marketplaceSellerAccountCollection.name, [
      sellerKey,
      accountKey,
    ]);
    if (existing.some(Boolean)) {
      return { status: "conflict" as const };
    }
    if (!matches(current.data, identity)) {
      return { status: "invalid" as const };
    }
    const association = {
      scope: identity.scope,
      providerId: identity.providerId,
      sellerId: identity.sellerId,
      subjectHash: identity.subjectHash,
      providerAccountRef: proof.data.providerAccountRef,
      country: proof.data.country,
      currency: proof.data.currency,
      proofHash: hash(proof.data.proofId),
      checkedAt: Date.now(),
      eligibility: "unchecked",
      actor: current.data.actor,
    };
    for (const [recordId, kind] of [
      [sellerKey, "seller"],
      [accountKey, "account"],
    ] as const) {
      await commitDocument(
        marketplaceSellerAccountCollection.name,
        recordId,
        { association: { ...association, kind }, published: false },
        {
          ctx: context,
          actor: "tancommerce-onboarding",
          expectedRevision: 0,
          expectedPendingVersion: 0,
        },
      );
    }
    await commitDocument(
      marketplaceOnboardingChallengeCollection.name,
      challengeId(token),
      { ...row.doc, state: { ...current.data, consumed: true } },
      {
        ctx: context,
        actor: "tancommerce-onboarding",
        expectedRevision: z.int().positive().parse(row.doc._revision),
        expectedPendingVersion: 0,
      },
    );
    await appendMarketplaceAudit(
      tx,
      {
        marketplaceId: identity.scope.marketplace,
        actor: current.data.actor,
        action: "marketplace.seller.account_associated",
        outcome: "success",
        targetType: "account_association",
        targetId: identity.sellerId,
        sellerId: identity.sellerId,
        at: association.checkedAt,
      },
      `seller-account:${identity.providerId}:${identity.scope.account}:${identity.scope.environment}:${identity.sellerId}:${identity.currency}:${association.checkedAt}`,
    );
    return {
      status: "associated" as const,
      sellerId: identity.sellerId,
      eligibility: "unchecked" as const,
    };
  });
}

type CapabilityStatus = "capability_active" | "restricted" | "unavailable";
async function refreshSellerCapability(
  value: Identity,
  inspect: (input: {
    scope: Identity["scope"];
    providerAccountRef: string;
    country: string;
    currency: string;
  }) => Promise<CapabilityStatus>,
): Promise<
  | { status: "invalid" | "stale" }
  | { status: "capability_active" | "restricted" | "unavailable"; checkedAt: number }
> {
  let identity: ReturnType<typeof contextOf>;
  try {
    identity = contextOf({
      scope: value.scope,
      providerId: value.providerId,
      sellerId: value.sellerId,
      sellerSubject: value.sellerSubject,
      currency: value.currency,
    });
  } catch {
    return { status: "invalid" };
  }
  const storage = await getCheckoutStorage();
  const sellerKey = sellerAssociationKey(identity);
  const sellerRow = await storage.getDocument(marketplaceSellerAccountCollection.name, sellerKey);
  const seller = associationSchema.safeParse(sellerRow?.doc.association);
  if (
    !sellerRow ||
    sellerRow.deletedAt ||
    !seller.success ||
    seller.data.kind !== "seller" ||
    seller.data.providerId !== identity.providerId ||
    seller.data.sellerId !== identity.sellerId ||
    seller.data.subjectHash !== identity.subjectHash ||
    seller.data.currency !== identity.currency ||
    JSON.stringify(seller.data.scope) !== JSON.stringify(identity.scope)
  ) {
    return { status: "invalid" };
  }
  const accountKey = accountAssociationKey(identity, seller.data.providerAccountRef);
  const accountRow = await storage.getDocument(marketplaceSellerAccountCollection.name, accountKey);
  const account = associationSchema.safeParse(accountRow?.doc.association);
  if (
    !accountRow ||
    accountRow.deletedAt ||
    !account.success ||
    account.data.kind !== "account" ||
    JSON.stringify({ ...account.data, kind: "seller" }) !== JSON.stringify(seller.data)
  ) {
    return { status: "invalid" };
  }
  const sellerRevision = z.int().positive().safeParse(sellerRow.doc._revision);
  const accountRevision = z.int().positive().safeParse(accountRow.doc._revision);
  if (!sellerRevision.success || !accountRevision.success) {
    return { status: "invalid" };
  }
  let status: CapabilityStatus;
  try {
    status = z.enum(["capability_active", "restricted", "unavailable"]).parse(
      await inspect({
        scope: { ...identity.scope },
        providerAccountRef: seller.data.providerAccountRef,
        country: seller.data.country,
        currency: seller.data.currency,
      }),
    );
  } catch {
    status = "unavailable";
  }
  const checkedAt = Date.now();
  return storage.transaction(async (tx) => {
    const records = await tx.getDocuments(marketplaceSellerAccountCollection.name, [
      sellerKey,
      accountKey,
    ]);
    const byId = new Map(records.map((row) => [row.id, row]));
    const latestSeller = byId.get(sellerKey);
    const latestAccount = byId.get(accountKey);
    if (
      !latestSeller ||
      latestSeller.deletedAt ||
      !latestAccount ||
      latestAccount.deletedAt ||
      latestSeller.doc._revision !== sellerRevision.data ||
      latestAccount.doc._revision !== accountRevision.data ||
      JSON.stringify(latestSeller.doc.association) !== JSON.stringify(sellerRow.doc.association) ||
      JSON.stringify(latestAccount.doc.association) !== JSON.stringify(accountRow.doc.association)
    ) {
      return { status: "stale" as const };
    }
    for (const [row, parsed] of [
      [latestSeller, seller.data],
      [latestAccount, account.data],
    ] as const) {
      await commitDocument(
        marketplaceSellerAccountCollection.name,
        row.id,
        {
          ...row.doc,
          association: { ...parsed, eligibility: status, capabilityCheckedAt: checkedAt },
        },
        {
          ctx: context,
          actor: "tancommerce-capability-check",
          expectedRevision: z.int().positive().parse(row.doc._revision),
          expectedPendingVersion: 0,
        },
      );
    }
    await appendMarketplaceAudit(
      tx,
      {
        marketplaceId: identity.scope.marketplace,
        actor: "tancommerce-provider-capability-check",
        action: "marketplace.seller.capability_updated",
        outcome: "success",
        targetType: "account_association",
        targetId: identity.sellerId,
        sellerId: identity.sellerId,
        at: checkedAt,
      },
      `seller-capability:${identity.providerId}:${identity.scope.account}:${identity.scope.environment}:${identity.sellerId}:${identity.currency}:${status}:${checkedAt}`,
    );
    return { status, checkedAt };
  });
}

/** Internal only; caller must authorize the host identity and recheck immediately before routing. */
export async function refreshStripeSellerCapability(value: Identity & { secretKey: string }) {
  if (value.providerId !== "stripe" || typeof value.secretKey !== "string") {
    return { status: "invalid" as const };
  }
  const secretKey = value.secretKey;
  return refreshSellerCapability(
    value,
    async (input) =>
      (
        await inspectStripeRecipient({
          scope: input.scope,
          secretKey,
          recipientId: input.providerAccountRef,
          country: input.country,
          currency: input.currency,
        })
      ).status,
  );
}

/** Trusted host must bind inspect to the same provider account and independently verify ownership. */
export async function refreshPaystackSellerCapability(
  value: Identity & {
    inspect: (input: {
      scope: Identity["scope"];
      subaccount: string;
      currency: string;
    }) => Promise<{ status: "active" | "inactive" | "unverified" | "unavailable" }>;
  },
) {
  if (value.providerId !== "paystack" || typeof value.inspect !== "function") {
    return { status: "invalid" as const };
  }
  const inspect = value.inspect;
  return refreshSellerCapability(value, async (input) => {
    if (!/^ACCT_[a-zA-Z0-9]+$/.test(input.providerAccountRef)) {
      return "unavailable";
    }
    const result = z
      .object({ status: z.enum(["active", "inactive", "unverified", "unavailable"]) })
      .parse(
        await inspect({
          scope: input.scope,
          subaccount: input.providerAccountRef,
          currency: input.currency,
        }),
      );
    return result.status === "active"
      ? "capability_active"
      : result.status === "inactive" || result.status === "unverified"
        ? "restricted"
        : "unavailable";
  });
}

/** Host verifier must bind the Flutterwave v4 account and seller-owned recipient. */
export async function refreshFlutterwaveSellerCapability(
  value: Identity & {
    inspect: (input: {
      scope: Identity["scope"];
      recipientId: string;
      sellerId: string;
      currency: string;
    }) => Promise<boolean>;
  },
) {
  if (value.providerId !== "flutterwave" || typeof value.inspect !== "function") {
    return { status: "invalid" as const };
  }
  const inspect = value.inspect;
  return refreshSellerCapability(value, async (input) => {
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(input.providerAccountRef)) {
      return "unavailable";
    }
    return (await inspect({
      scope: input.scope,
      recipientId: input.providerAccountRef,
      sellerId: value.sellerId,
      currency: input.currency,
    }))
      ? "capability_active"
      : "restricted";
  });
}

/**
 * Internal preflight only. The host resolver must lock its seller identity rows until the
 * transaction commits. A ready result is not an authorization to move funds: the worker must
 * revalidate identity, capability, allocation and the claim immediately before each transfer.
 */
type DestinationPreparation = {
  checkoutId: string;
  scope: z.input<typeof scopeSchema>;
  resolveSellerSubjects: (input: {
    transaction: StorageOps;
    marketplaceId: string;
    sellerIds: ReadonlyArray<string>;
  }) => Promise<Array<{ sellerId: string; sellerSubject: string }>>;
};
async function prepareMarketplaceDestinations(
  value: DestinationPreparation,
  provider: "stripe" | "paystack" | "flutterwave",
) {
  const unavailable = { status: "unavailable" as const };
  const parsedScope = scopeSchema.safeParse(value.scope);
  if (
    !parsedScope.success ||
    (provider === "paystack" &&
      (!/^[1-9][0-9]*$/.test(value.scope.account) ||
        !Number.isSafeInteger(Number(value.scope.account)))) ||
    !/^checkout-[a-f0-9]{64}$/.test(value.checkoutId) ||
    typeof value.resolveSellerSubjects !== "function"
  ) {
    return unavailable;
  }
  const scope = validatePaymentProviderScope(parsedScope.data);
  const checkoutId = value.checkoutId;
  const resolveSellerSubjects = value.resolveSellerSubjects;
  const storage = await getCheckoutStorage();
  try {
    return await storage.transaction(async (tx) => {
      const attempt = await tx.getDocument(checkoutAttemptCollection.name, checkoutId);
      if (!attempt || attempt.deletedAt || attempt.doc.marketplaceEnabled !== true) {
        return unavailable;
      }
      const reservation = readReservation(attempt.doc);
      const allocation = validateMarketplaceAllocationSnapshot(attempt.doc.marketplaceAllocation);
      const quote = z
        .object({
          items: z.array(
            z.object({
              variantId: id,
              quantity: z.int().positive(),
              unitAmount: z.int().nonnegative(),
              currency: z.string(),
            }),
          ),
        })
        .parse(attempt.doc.quote);
      const quoteLines = new Map(quote.items.map((line) => [line.variantId, line]));
      const ranges = new Map(allocation.ranges.map((range) => [range.lineId, range]));
      if (
        reservation.reservationState !== "held" ||
        reservation.paymentStatus !== "pending" ||
        reservation.expiresAt <= Date.now() ||
        allocation.marketplaceId !== scope.marketplace ||
        allocation.currency !== reservation.quote.currency ||
        allocation.payableAmount !== reservation.quote.payableAmount ||
        allocation.feeBearer !== "platform" ||
        (provider === "paystack" && !["GHS", "NGN", "ZAR", "USD"].includes(allocation.currency)) ||
        (provider === "paystack" && allocation.routing !== "payment") ||
        (provider === "flutterwave" && allocation.routing !== "fulfillment") ||
        !reservation.quote.adjustments ||
        allocation.shipping !== reservation.quote.adjustments.shipping ||
        !matchesMarketplaceQuoteTax(allocation, reservation.quote.adjustments) ||
        allocation.discounts.reduce((sum, item) => sum + BigInt(item.amount), 0n) !==
          BigInt(reservation.quote.adjustments.discount) ||
        quoteLines.size !== quote.items.length ||
        ranges.size !== quoteLines.size ||
        [...ranges].some(([lineId, range]) => {
          const line = quoteLines.get(lineId);
          return (
            !line ||
            line.quantity !== range.end ||
            line.unitAmount !== range.unitAmount ||
            line.currency !== allocation.currency
          );
        })
      ) {
        return unavailable;
      }
      const expected = allocation.sellers.filter((seller) => seller.amount > 0);
      if (
        expected.length === 0 ||
        expected.length > 100 ||
        (provider === "paystack" && expected.length < 2) ||
        (provider === "flutterwave" && expected.length !== 2)
      ) {
        return unavailable;
      }
      const subjects = z
        .array(z.strictObject({ sellerId: id, sellerSubject: id }))
        .max(100)
        .parse(
          await resolveSellerSubjects({
            transaction: tx,
            marketplaceId: allocation.marketplaceId,
            sellerIds: expected.map((seller) => seller.sellerId),
          }),
        );
      const bySeller = new Map(
        subjects.map((subject) => [subject.sellerId, subject.sellerSubject]),
      );
      if (
        subjects.length !== expected.length ||
        bySeller.size !== expected.length ||
        expected.some((seller) => !bySeller.has(seller.sellerId))
      ) {
        return unavailable;
      }
      const identities = expected.map((seller) =>
        contextOf({
          scope,
          providerId: provider,
          sellerId: seller.sellerId,
          sellerSubject: bySeller.get(seller.sellerId) ?? "",
          currency: allocation.currency,
        }),
      );
      const sellerKeys = identities.map(sellerAssociationKey);
      const sellerRows = await tx.getDocuments(marketplaceSellerAccountCollection.name, sellerKeys);
      const sellerById = new Map(sellerRows.map((row) => [row.id, row]));
      const now = Date.now();
      const sellers: Array<{
        sellerId: string;
        recipientId: string;
        country: string;
        amount: number;
        capabilityCheckedAt: number;
        sellerRevision: number;
        accountRevision: number;
        subjectHash: string;
        proofHash: string;
      }> = [];
      for (let i = 0; i < expected.length; i++) {
        const identity = identities[i];
        const expectedSeller = expected[i];
        if (!identity || !expectedSeller) {
          return unavailable;
        }
        const row = sellerById.get(sellerKeys[i] ?? "");
        const seller = associationSchema.safeParse(row?.doc.association);
        if (
          !row ||
          row.deletedAt ||
          !seller.success ||
          seller.data.kind !== "seller" ||
          seller.data.providerId !== provider ||
          seller.data.sellerId !== identity.sellerId ||
          seller.data.subjectHash !== identity.subjectHash ||
          seller.data.currency !== allocation.currency ||
          JSON.stringify(seller.data.scope) !== JSON.stringify(scope) ||
          seller.data.eligibility !== "capability_active" ||
          !seller.data.capabilityCheckedAt ||
          seller.data.capabilityCheckedAt > now ||
          now - seller.data.capabilityCheckedAt > 300_000 ||
          (provider === "stripe" && !/^acct_[a-zA-Z0-9]+$/.test(seller.data.providerAccountRef)) ||
          (provider === "paystack" &&
            !/^ACCT_[a-zA-Z0-9]+$/.test(seller.data.providerAccountRef)) ||
          (provider === "flutterwave" &&
            !/^[a-zA-Z0-9_-]{1,128}$/.test(seller.data.providerAccountRef)) ||
          (provider === "stripe" && seller.data.providerAccountRef === scope.account)
        ) {
          return unavailable;
        }
        const accountKey = accountAssociationKey(identity, seller.data.providerAccountRef);
        const accountRow = await tx.getDocument(
          marketplaceSellerAccountCollection.name,
          accountKey,
        );
        const account = associationSchema.safeParse(accountRow?.doc.association);
        const sellerRevision = z.int().positive().safeParse(row.doc._revision);
        const accountRevision = z.int().positive().safeParse(accountRow?.doc._revision);
        if (
          !accountRow ||
          accountRow.deletedAt ||
          !account.success ||
          account.data.kind !== "account" ||
          JSON.stringify({ ...account.data, kind: "seller" }) !== JSON.stringify(seller.data) ||
          !sellerRevision.success ||
          !accountRevision.success
        ) {
          return unavailable;
        }
        sellers.push({
          sellerId: identity.sellerId,
          recipientId: seller.data.providerAccountRef,
          country: seller.data.country,
          amount: expectedSeller.amount,
          capabilityCheckedAt: seller.data.capabilityCheckedAt,
          sellerRevision: sellerRevision.data,
          accountRevision: accountRevision.data,
          subjectHash: identity.subjectHash,
          proofHash: seller.data.proofHash,
        });
      }
      return {
        status: "ready" as const,
        marketplaceId: allocation.marketplaceId,
        currency: allocation.currency,
        quoteVersion: reservation.quote.version,
        sellers,
      };
    });
  } catch {
    return unavailable;
  }
}

export async function prepareStripeMarketplaceDestinations(value: DestinationPreparation) {
  return prepareMarketplaceDestinations(value, "stripe");
}

/** Internal preflight; a host must still bind the result and recheck eligibility before payment. */
export async function preparePaystackMarketplaceDestinations(value: DestinationPreparation) {
  return prepareMarketplaceDestinations(value, "paystack");
}

const routingSellerSchema = z.strictObject({
  sellerId: id,
  recipientId: z.string().regex(/^[a-zA-Z0-9_.:-]{1,256}$/),
  country: z.string().regex(/^[A-Z]{2}$/),
  amount: z.int().positive(),
  capabilityCheckedAt: z.int().positive(),
  sellerRevision: z.int().positive(),
  accountRevision: z.int().positive(),
  subjectHash: z.hash("sha256"),
  proofHash: z.hash("sha256"),
});
const routingBaseSchema = z.strictObject({
  provider: z.enum(["stripe", "paystack", "flutterwave"]),
  scope: scopeSchema,
  currency: z.string().regex(/^[A-Z]{3}$/),
  quoteVersion: z.hash("sha256"),
  allocationDigest: z.hash("sha256"),
  sellers: z.array(routingSellerSchema).min(1).max(100),
});
const routingSchema = routingBaseSchema.extend({ digest: z.hash("sha256") });
type StoredDocument = NonNullable<Awaited<ReturnType<StorageOps["getDocument"]>>>["doc"];
function routingDigest(value: z.infer<typeof routingSchema>) {
  const { digest: _digest, ...base } = value;
  return hash(JSON.stringify(routingBaseSchema.parse(base)));
}
const emptyRouting = z.strictObject({});
function stableSellers(sellers: Array<z.infer<typeof routingSellerSchema>>) {
  return sellers.map(({ sellerId, recipientId, country, amount, subjectHash, proofHash }) => [
    sellerId,
    recipientId,
    country,
    amount,
    subjectHash,
    proofHash,
  ]);
}

/** Validate the frozen route against the checkout, not the current seller capability. */
function readMarketplaceRouting(
  doc: StoredDocument,
  checkoutId: string,
  expectedScope: z.input<typeof scopeSchema>,
  provider: "stripe" | "paystack" | "flutterwave",
) {
  const scope = scopeSchema.parse(expectedScope);
  const route = routingSchema.parse(doc.marketplaceRouting);
  const allocation = validateMarketplaceAllocationSnapshot(doc.marketplaceAllocation);
  const reservation = readReservation(doc);
  const quote = z
    .object({
      items: z.array(
        z.object({
          variantId: id,
          quantity: z.int().positive(),
          unitAmount: z.int().nonnegative(),
          currency: z.string(),
        }),
      ),
    })
    .parse(doc.quote);
  const quoteLines = new Map(quote.items.map((line) => [line.variantId, line]));
  const ranges = new Map(allocation.ranges.map((range) => [range.lineId, range]));
  const expected = allocation.sellers.filter((seller) => seller.amount > 0);
  if (
    !/^checkout-[a-f0-9]{64}$/.test(checkoutId) ||
    doc.marketplaceEnabled !== true ||
    route.provider !== provider ||
    (provider === "stripe" && !/^acct_[a-zA-Z0-9]+$/.test(scope.account)) ||
    (provider === "paystack" && !/^[1-9][0-9]*$/.test(scope.account)) ||
    (provider === "paystack" &&
      (!Number.isSafeInteger(Number(scope.account)) ||
        !["GHS", "NGN", "ZAR", "USD"].includes(allocation.currency) ||
        allocation.routing !== "payment" ||
        expected.length < 2)) ||
    (provider === "flutterwave" &&
      (allocation.routing !== "fulfillment" || expected.length !== 2)) ||
    JSON.stringify(route.scope) !== JSON.stringify(scope) ||
    route.scope.marketplace !== allocation.marketplaceId ||
    route.currency !== allocation.currency ||
    route.currency !== reservation.quote.currency ||
    route.quoteVersion !== reservation.quote.version ||
    route.allocationDigest !== hash(JSON.stringify(doc.marketplaceAllocation)) ||
    route.digest !== routingDigest(route) ||
    allocation.feeBearer !== "platform" ||
    allocation.payableAmount !== reservation.quote.payableAmount ||
    !reservation.quote.adjustments ||
    allocation.shipping !== reservation.quote.adjustments.shipping ||
    !matchesMarketplaceQuoteTax(allocation, reservation.quote.adjustments) ||
    allocation.discounts.reduce((sum, item) => sum + BigInt(item.amount), 0n) !==
      BigInt(reservation.quote.adjustments.discount) ||
    quoteLines.size !== quote.items.length ||
    ranges.size !== quoteLines.size ||
    [...ranges].some(([lineId, range]) => {
      const line = quoteLines.get(lineId);
      return (
        !line ||
        line.quantity !== range.end ||
        line.unitAmount !== range.unitAmount ||
        line.currency !== allocation.currency
      );
    }) ||
    route.sellers.length !== expected.length ||
    new Set(route.sellers.map((seller) => seller.recipientId)).size !== route.sellers.length ||
    route.sellers.some(
      (seller, index) =>
        seller.sellerId !== expected[index]?.sellerId ||
        seller.amount !== expected[index]?.amount ||
        (provider === "stripe" && !/^acct_[a-zA-Z0-9]+$/.test(seller.recipientId)) ||
        (provider === "paystack" && !/^ACCT_[a-zA-Z0-9]+$/.test(seller.recipientId)) ||
        (provider === "flutterwave" && !/^[a-zA-Z0-9_-]{1,128}$/.test(seller.recipientId)) ||
        (provider === "stripe" && seller.recipientId === scope.account),
    )
  ) {
    throw new Error("Marketplace routing is inconsistent");
  }
  return {
    marketplaceId: allocation.marketplaceId,
    scope: route.scope,
    currency: route.currency,
    quoteVersion: route.quoteVersion,
    transferGroup: `order-${hash(checkoutId)}`,
    sellers: route.sellers,
  };
}

export function readStripeMarketplaceRouting(
  doc: StoredDocument,
  checkoutId: string,
  scope: z.input<typeof scopeSchema>,
) {
  return readMarketplaceRouting(doc, checkoutId, scope, "stripe");
}

export function readPaystackMarketplaceRouting(
  doc: StoredDocument,
  checkoutId: string,
  scope: z.input<typeof scopeSchema>,
) {
  const route = readMarketplaceRouting(doc, checkoutId, scope, "paystack");
  const allocation = validateMarketplaceAllocationSnapshot(doc.marketplaceAllocation);
  return {
    ...route,
    payableAmount: allocation.payableAmount,
    platformAmount: allocation.platformAmount,
    feeBearer: allocation.feeBearer,
    routing: allocation.routing,
  };
}

export function readFlutterwaveMarketplaceRouting(
  doc: StoredDocument,
  checkoutId: string,
  scope: z.input<typeof scopeSchema>,
) {
  const route = readMarketplaceRouting(doc, checkoutId, scope, "flutterwave");
  const allocation = validateMarketplaceAllocationSnapshot(doc.marketplaceAllocation);
  return {
    ...route,
    payableAmount: allocation.payableAmount,
    platformAmount: allocation.platformAmount,
    feeBearer: allocation.feeBearer,
    routing: allocation.routing,
  };
}

/** Resolve the private, bidirectional account association for a verified Connect event. */
export async function resolveStripePayoutSeller(
  transaction: StorageOps,
  platformAccount: string,
  environment: "live" | "test",
  connectedAccount: string,
) {
  const scope = { account: platformAccount, environment };
  const key = accountAssociationKey({ providerId: "stripe", scope }, connectedAccount);
  const collection = marketplaceSellerAccountCollection.name;
  const row = await transaction.getDocument(collection, key);
  const association = associationSchema.safeParse(row?.doc.association);
  if (!row || row.deletedAt || !association.success) {
    return null;
  }
  const account = association.data;
  if (
    account.kind !== "account" ||
    account.providerId !== "stripe" ||
    account.scope.account !== platformAccount ||
    account.scope.environment !== environment ||
    account.providerAccountRef !== connectedAccount
  ) {
    return null;
  }
  const seller = await transaction.getDocument(collection, sellerAssociationKey(account));
  const sellerAssociation = associationSchema.safeParse(seller?.doc.association);
  if (
    !seller ||
    seller.deletedAt ||
    !sellerAssociation.success ||
    JSON.stringify(sellerAssociation.data) !== JSON.stringify({ ...account, kind: "seller" })
  ) {
    return null;
  }
  return { scope: account.scope, sellerId: account.sellerId, subjectHash: account.subjectHash };
}

/** Called under the movement transaction after the host locks the seller's identity mapping. */
type SellerAssociationCheck = {
  scope: z.input<typeof scopeSchema>;
  sellerId: string;
  sellerSubject: string;
  currency: string;
  recipientId: string;
  country: string;
  subjectHash: string;
  proofHash: string;
};
async function checkSellerAssociationForProvider(
  transaction: StorageOps,
  providerId: "stripe" | "flutterwave",
  value: SellerAssociationCheck,
): Promise<boolean> {
  try {
    const identity = contextOf({
      scope: value.scope,
      providerId,
      sellerId: value.sellerId,
      sellerSubject: value.sellerSubject,
      currency: value.currency,
    });
    if (identity.subjectHash !== value.subjectHash) {
      return false;
    }
    const sellerKey = sellerAssociationKey(identity);
    const accountKey = accountAssociationKey(identity, value.recipientId);
    const rows = await transaction.getDocuments(marketplaceSellerAccountCollection.name, [
      sellerKey,
      accountKey,
    ]);
    const byId = new Map(rows.map((row) => [row.id, row]));
    const sellerRow = byId.get(sellerKey);
    const accountRow = byId.get(accountKey);
    const seller = associationSchema.safeParse(sellerRow?.doc.association);
    const account = associationSchema.safeParse(accountRow?.doc.association);
    const now = Date.now();
    return Boolean(
      sellerRow &&
      !sellerRow.deletedAt &&
      accountRow &&
      !accountRow.deletedAt &&
      seller.success &&
      account.success &&
      seller.data.kind === "seller" &&
      account.data.kind === "account" &&
      JSON.stringify({ ...account.data, kind: "seller" }) === JSON.stringify(seller.data) &&
      JSON.stringify(seller.data.scope) === JSON.stringify(identity.scope) &&
      seller.data.providerId === providerId &&
      seller.data.sellerId === identity.sellerId &&
      seller.data.subjectHash === identity.subjectHash &&
      seller.data.proofHash === value.proofHash &&
      seller.data.providerAccountRef === value.recipientId &&
      seller.data.country === value.country &&
      seller.data.currency === identity.currency &&
      seller.data.eligibility === "capability_active" &&
      seller.data.capabilityCheckedAt &&
      seller.data.capabilityCheckedAt <= now &&
      now - seller.data.capabilityCheckedAt <= 300_000,
    );
  } catch {
    return false;
  }
}

export async function checkStripeSellerAssociation(
  transaction: StorageOps,
  value: SellerAssociationCheck,
) {
  return checkSellerAssociationForProvider(transaction, "stripe", value);
}

/** Resolve only a fresh, capability-checked Stripe recipient for the locked host seller identity. */
export async function getStripeSellerPayoutRecipient(
  transaction: StorageOps,
  value: Pick<SellerAssociationCheck, "scope" | "sellerId" | "sellerSubject" | "currency">,
): Promise<{ recipientId: string } | null> {
  try {
    const identity = contextOf({ ...value, providerId: "stripe" });
    const sellerKey = sellerAssociationKey(identity);
    const row = await transaction.getDocument(marketplaceSellerAccountCollection.name, sellerKey);
    const association = associationSchema.safeParse(row?.doc.association);
    if (
      !row ||
      row.deletedAt ||
      !association.success ||
      association.data.kind !== "seller" ||
      JSON.stringify(association.data.scope) !== JSON.stringify(identity.scope) ||
      association.data.providerId !== "stripe" ||
      association.data.sellerId !== identity.sellerId ||
      association.data.subjectHash !== identity.subjectHash ||
      association.data.currency !== identity.currency ||
      !/^acct_[a-zA-Z0-9]+$/.test(association.data.providerAccountRef)
    ) {
      return null;
    }
    const recipientId = association.data.providerAccountRef;
    const valid = await checkStripeSellerAssociation(transaction, {
      scope: identity.scope,
      sellerId: identity.sellerId,
      sellerSubject: identity.sellerSubject,
      currency: identity.currency,
      recipientId,
      country: association.data.country,
      subjectHash: identity.subjectHash,
      proofHash: association.data.proofHash,
    });
    return valid ? { recipientId } : null;
  } catch {
    return null;
  }
}

export async function checkFlutterwaveSellerAssociation(
  transaction: StorageOps,
  value: SellerAssociationCheck,
) {
  return checkSellerAssociationForProvider(transaction, "flutterwave", value);
}

/** Internal preflight binding, not payment authorization. The caller must verify shopper ownership. */
async function bindMarketplaceDestinations(
  value: DestinationPreparation,
  provider: "stripe" | "paystack" | "flutterwave",
) {
  const unavailable = { status: "unavailable" as const };
  const checkoutId = value.checkoutId;
  const scope = scopeSchema.safeParse(value.scope);
  if (!scope.success || !/^checkout-[a-f0-9]{64}$/.test(checkoutId)) {
    return unavailable;
  }
  const storage = await getCheckoutStorage();
  try {
    return await storage.transaction(async (tx) => {
      const initial = await tx.getDocument(checkoutAttemptCollection.name, checkoutId);
      if (!initial || initial.deletedAt) {
        return unavailable;
      }
      const prepared = await prepareMarketplaceDestinations(
        {
          ...value,
          checkoutId,
          scope: scope.data,
        },
        provider,
      );
      if (prepared.status !== "ready") {
        return unavailable;
      }
      const current = await tx.getDocument(checkoutAttemptCollection.name, checkoutId);
      if (!current || current.deletedAt || current.doc._revision !== initial.doc._revision) {
        return unavailable;
      }
      const base = routingBaseSchema.parse({
        provider,
        scope: scope.data,
        currency: prepared.currency,
        quoteVersion: prepared.quoteVersion,
        allocationDigest: hash(JSON.stringify(current.doc.marketplaceAllocation)),
        sellers: prepared.sellers,
      });
      const candidate = routingSchema.parse({ ...base, digest: hash(JSON.stringify(base)) });
      const raw = current.doc.marketplaceRouting;
      const existing =
        raw === undefined || raw === null || emptyRouting.safeParse(raw).success
          ? null
          : routingSchema.safeParse(raw);
      if (existing) {
        if (
          !existing.success ||
          existing.data.digest !== routingDigest(existing.data) ||
          existing.data.provider !== candidate.provider ||
          JSON.stringify(existing.data.scope) !== JSON.stringify(candidate.scope) ||
          existing.data.currency !== candidate.currency ||
          existing.data.quoteVersion !== candidate.quoteVersion ||
          existing.data.allocationDigest !== candidate.allocationDigest ||
          JSON.stringify(stableSellers(existing.data.sellers)) !==
            JSON.stringify(stableSellers(candidate.sellers))
        ) {
          return unavailable;
        }
        return { status: "bound" as const, duplicate: true };
      }
      if (
        hasProviderIdentity(current.doc.providerIdentity) ||
        current.doc.providerReferenceKey ||
        current.doc.providerSessionKey ||
        current.doc.stripeAccountId ||
        current.doc.stripeSessionId ||
        current.doc.stripeIdempotencyKey ||
        (current.doc.providerAttempt &&
          !emptyRouting.safeParse(current.doc.providerAttempt).success)
      ) {
        return unavailable;
      }
      await commitDocument(
        checkoutAttemptCollection.name,
        checkoutId,
        { ...current.doc, marketplaceRouting: candidate },
        {
          ctx: context,
          actor: "tancommerce-marketplace-binding",
          expectedRevision: z.int().positive().parse(current.doc._revision),
          expectedPendingVersion: 0,
        },
      );
      return { status: "bound" as const, duplicate: false };
    });
  } catch {
    return unavailable;
  }
}

export async function bindStripeMarketplaceDestinations(value: DestinationPreparation) {
  return bindMarketplaceDestinations(value, "stripe");
}

export async function bindPaystackMarketplaceDestinations(value: DestinationPreparation) {
  return bindMarketplaceDestinations(value, "paystack");
}

export async function bindFlutterwaveMarketplaceDestinations(value: DestinationPreparation) {
  return bindMarketplaceDestinations(value, "flutterwave");
}

type ActivationEmail = NonNullable<MarketplaceOnboardingConfig["activationEmail"]>;

export async function deliverStripeSellerActivationEmail(
  documentId: string,
  options: ActivationEmail,
) {
  const storage = await getCheckoutStorage();
  const message = await storage.transaction(async (transaction) => {
    const row = await transaction.getDocument(marketplaceSellerAccountCollection.name, documentId);
    const association = associationSchema.safeParse(row?.doc.association);
    if (!row || row.deletedAt || row.doc.published !== false || !association.success) {
      return null;
    }
    const seller = association.data;
    if (
      seller.kind !== "seller" ||
      seller.providerId !== "stripe" ||
      seller.eligibility !== "capability_active" ||
      seller.scope.marketplace !== options.marketplaceId
    ) {
      return null;
    }
    const recipient = await options.resolveRecipient({
      transaction,
      sellerId: seller.sellerId,
      scope: seller.scope,
    });
    if (!recipient) {
      return null;
    }
    const verified = await getStripeSellerPayoutRecipient(transaction, {
      scope: seller.scope,
      sellerId: seller.sellerId,
      sellerSubject: recipient.sellerSubject,
      currency: seller.currency,
    });
    if (verified?.recipientId !== seller.providerAccountRef) {
      return null;
    }
    const digest = hash(
      JSON.stringify([
        seller.scope.marketplace,
        seller.scope.account,
        seller.scope.environment,
        seller.sellerId,
        seller.subjectHash,
        seller.providerAccountRef,
      ]),
    );
    return {
      to: z.email().max(254).parse(recipient.email),
      subject: "Your Stripe seller account is ready",
      ...orderEmailBody(
        "Stripe confirmed that your seller account can receive marketplace transfers. Sign in to your seller account for details.",
      ),
      idempotencyKey: `tancommerce-stripe-seller-active-${digest}`,
    };
  });
  if (!message) {
    return;
  }
  const adapter = getMailAdapter();
  if (adapter === noopMailAdapter) {
    throw new Error("Stripe seller activation mail adapter is unavailable.");
  }
  try {
    await adapter.send(message);
  } catch {
    throw new Error("Stripe seller activation email delivery failed.");
  }
}

export function stripeSellerActivationEmailHandler(options: ActivationEmail) {
  const eventSchema = z.object({ association: associationSchema });
  return defineEventHandler({
    id: `tancommerce.stripe-seller-activation-${hash(options.marketplaceId).slice(0, 12)}`,
    on: "document.updated",
    collection: marketplaceSellerAccountCollection.name,
    maxAttempts: 10,
    where(event) {
      const current = eventSchema.safeParse(event.payload).data?.association;
      const previous = eventSchema.safeParse(event.previous).data?.association;
      return (
        current?.kind === "seller" &&
        current.providerId === "stripe" &&
        current.scope.marketplace === options.marketplaceId &&
        current.eligibility === "capability_active" &&
        Boolean(previous && previous.eligibility !== "capability_active")
      );
    },
    async run({ event }) {
      if (event.documentId) {
        await deliverStripeSellerActivationEmail(event.documentId, options);
      }
    },
  });
}
