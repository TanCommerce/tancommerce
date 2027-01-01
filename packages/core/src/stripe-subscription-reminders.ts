import { createHash } from "node:crypto";
import { CmsError } from "@tanstack/cms-core";
import { commitDocument, systemContext } from "@tanstack/cms-core/server";
import type Stripe from "stripe";
import { z } from "zod";
import { getCheckoutStorage } from "./checkout-store.ts";
import { subscriptionRenewalReminderCollection } from "./collections/index.ts";
import { formatMoney } from "./money.ts";
import { getMailAdapter, noopMailAdapter } from "./mail.ts";

const collection = subscriptionRenewalReminderCollection.name;
const context = systemContext("manage private Stripe subscription renewal reminders");

const recurringInterval = z.enum(["day", "week", "month", "year"]);
const intervalCount = z.number().int().positive();
const leadDays = z.number().int().positive().max(365);
const unixSeconds = z.number().int().positive().max(253_402_300_799);

export type StripeSubscriptionReminderGroup = "yearly" | "multi_month" | "monthly_or_shorter";

export type StripeSubscriptionReminder = {
  idempotencyKey: string;
  leadDays: number;
  dueAt: number;
  renewalAt: number;
  sequence: 1 | 2;
};

export type StripeSubscriptionReminderPolicy = Partial<
  Record<StripeSubscriptionReminderGroup, number | Array<number>>
>;

export function stripeCoolingOffNoticeEligible(input: {
  enabled: boolean;
  billingCountrySnapshot?: string;
  sequence: 1 | 2;
  subscriptionStartDate: unknown;
  paymentMethodType: string;
  recurring: { interval: unknown; intervalCount: unknown };
  trialEnding: boolean;
  discountedPriceIncrease: boolean;
}) {
  const startDate = unixSeconds.safeParse(input.subscriptionStartDate);
  const interval = recurringInterval.safeParse(input.recurring.interval);
  const intervalCountResult = intervalCount.safeParse(input.recurring.intervalCount);
  const annualRenewal =
    interval.success &&
    intervalCountResult.success &&
    ((interval.data === "year" && intervalCountResult.data >= 1) ||
      (interval.data === "week" && intervalCountResult.data >= 52) ||
      (interval.data === "day" && intervalCountResult.data >= 365) ||
      (interval.data === "month" && intervalCountResult.data >= 12));
  return (
    input.enabled &&
    input.billingCountrySnapshot === "GB" &&
    input.sequence === 1 &&
    startDate.success &&
    startDate.data >= Date.UTC(2027, 0, 1) / 1000 &&
    input.paymentMethodType === "card" &&
    (annualRenewal || input.trialEnding || input.discountedPriceIncrease)
  );
}

export function parseStripeSubscriptionReminderPolicy(
  input: unknown,
): StripeSubscriptionReminderPolicy {
  const raw = z
    .object({
      yearly: z.union([leadDays, z.array(leadDays).min(1).max(2)]).optional(),
      multi_month: z.union([leadDays, z.array(leadDays).min(1).max(2)]).optional(),
      monthly_or_shorter: z.union([leadDays, z.array(leadDays).min(1).max(1)]).optional(),
    })
    .strict()
    .parse(input);
  const policy: StripeSubscriptionReminderPolicy = {};
  for (const group of ["yearly", "multi_month", "monthly_or_shorter"] as const) {
    const value = raw[group];
    if (value === undefined) {
      continue;
    }
    const days = Array.isArray(value) ? value : [value];
    const [firstDay, secondDay] = days;
    if (
      new Set(days).size !== days.length ||
      (days.length === 2 &&
        firstDay !== undefined &&
        secondDay !== undefined &&
        firstDay <= secondDay)
    ) {
      throw new Error(`Invalid ${group} subscription reminder order.`);
    }
    policy[group] = days;
  }
  return policy;
}

const reminderDocument = z.object({
  published: z.literal(false).optional(),
  reminderKey: z.string().min(1),
  accountKey: z.string().regex(/^[a-f0-9]{64}$/),
  stripeSubscriptionId: z.string().regex(/^sub_[A-Za-z0-9]{1,128}$/),
  stripeCustomerId: z.string().regex(/^cus_[A-Za-z0-9]{1,128}$/),
  signupId: z.uuid(),
  email: z.email().max(254),
  billingCountrySnapshot: z.union([z.string().regex(/^[A-Z]{2}$/), z.literal("")]).optional(),
  renewalAt: z.number().int().positive(),
  dueAt: z.number().int(),
  leadDays: z.number().int().positive().max(365),
  sequence: z.union([z.literal(1), z.literal(2)]),
  idempotencyKey: z.string().regex(/^tancommerce-subscription-reminder-[a-f0-9]{64}$/),
  status: z.enum(["queued", "sending", "sent", "cancelled", "skipped"]),
  attempts: z.number().int().nonnegative(),
  nextAttemptAt: z.number().int().nonnegative().optional(),
  leaseUntil: z.number().int().nonnegative().optional(),
  sentAt: z.number().int().nonnegative().optional(),
  coolingOffDeadlineAt: z.number().int().nonnegative().optional(),
  manualCoolingOff: z.boolean().optional(),
  requestedBy: z.union([z.string().regex(/^[a-f0-9]{64}$/), z.literal("")]).optional(),
});
type ReminderDocument = z.infer<typeof reminderDocument>;

function reminderRecurringLine(
  invoice: Pick<Stripe.Invoice, "lines" | "discounts">,
  subscriptionId: string,
  subscriptionItemId: string,
) {
  if (invoice.lines.has_more || invoice.lines.data.length !== 1 || invoice.discounts.length > 0) {
    return null;
  }
  const line = invoice.lines.data[0];
  const source = line?.parent?.subscription_item_details;
  if (
    !line ||
    !source ||
    source.subscription !== subscriptionId ||
    source.subscription_item !== subscriptionItemId ||
    source.proration ||
    !/^[a-z]{3}$/.test(line.currency) ||
    !Number.isSafeInteger(line.subtotal) ||
    line.subtotal < 0
  ) {
    return null;
  }
  const discount = (line.discount_amounts ?? []).reduce((sum, item) => sum + item.amount, 0);
  const pretaxCredits = line.pretax_credit_amounts ?? [];
  if (
    pretaxCredits.some((item) => item.type !== "discount") ||
    pretaxCredits.reduce((sum, item) => sum + item.amount, 0) !== discount
  ) {
    return null;
  }
  const amount = line.subtotal - discount;
  return Number.isSafeInteger(amount) && amount >= 0
    ? { amount, discount, currency: line.currency }
    : null;
}

async function stripeRecurringPriceIncrease(input: {
  stripe: Pick<Stripe, "invoices">;
  subscription: Stripe.Subscription;
  preview: Stripe.Invoice;
  customerId: string;
  livemode: boolean;
}) {
  const currentItem = input.subscription.items.data[0];
  const latestInvoiceId =
    typeof input.subscription.latest_invoice === "string"
      ? input.subscription.latest_invoice
      : input.subscription.latest_invoice?.id;
  if (!currentItem || !latestInvoiceId) {
    return null;
  }
  const previous = await input.stripe.invoices.retrieve(latestInvoiceId);
  if (
    previous.id !== latestInvoiceId ||
    previous.livemode !== input.livemode ||
    previous.status !== "paid" ||
    previous.billing_reason !== "subscription_cycle" ||
    (typeof previous.customer === "string" ? previous.customer : previous.customer?.id) !==
      input.customerId ||
    (typeof previous.parent?.subscription_details?.subscription === "string"
      ? previous.parent.subscription_details.subscription
      : previous.parent?.subscription_details?.subscription?.id) !== input.subscription.id
  ) {
    return null;
  }
  const priorLine = reminderRecurringLine(previous, input.subscription.id, currentItem.id);
  const nextLine = reminderRecurringLine(input.preview, input.subscription.id, currentItem.id);
  return priorLine &&
    nextLine &&
    priorLine.currency === nextLine.currency &&
    nextLine.amount > priorLine.amount
    ? {
        previousAmount: priorLine.amount,
        previousDiscount: priorLine.discount,
        amount: nextLine.amount,
        currency: nextLine.currency,
      }
    : null;
}

type StoredReminder = { id: string; deletedAt?: unknown; doc: unknown };
type ReminderTransaction = Parameters<
  Parameters<Awaited<ReturnType<typeof getCheckoutStorage>>["transaction"]>[0]
>[0];

function accountKey(scope: { account: string; livemode: boolean }) {
  return createHash("sha256")
    .update(
      JSON.stringify(["stripe-subscription-reminder-account-v1", scope.account, scope.livemode]),
    )
    .digest("hex");
}

function reminderRecordId(reminder: StripeSubscriptionReminder) {
  return reminder.idempotencyKey.slice("tancommerce-subscription-reminder-".length);
}

function revisionOf(row: StoredReminder | null) {
  const parsed = z
    .object({ _revision: z.number().int().nonnegative().optional() })
    .passthrough()
    .safeParse(row?.doc);
  return parsed.success ? (parsed.data._revision ?? 0) : 0;
}

async function writeReminder(
  transaction: ReminderTransaction,
  id: string,
  row: StoredReminder | null,
  value: ReminderDocument,
) {
  const normalized = { ...value };
  for (const key of [
    "nextAttemptAt",
    "leaseUntil",
    "sentAt",
    "coolingOffDeadlineAt",
    "billingCountrySnapshot",
    "manualCoolingOff",
    "requestedBy",
  ] as const) {
    if (normalized[key] === undefined) {
      delete normalized[key];
    }
  }
  await commitDocument(collection, id, normalized, {
    actor: "tancommerce-subscription-reminder",
    ctx: context,
    expectedRevision: revisionOf(row),
    expectedPendingVersion: 0,
  });
}

/** Group a Stripe recurring Price using the 9.6.0 reminder plan categories. */
export function stripeSubscriptionReminderGroup(input: {
  interval: unknown;
  intervalCount: unknown;
}): StripeSubscriptionReminderGroup | null {
  const interval = recurringInterval.safeParse(input.interval);
  const count = intervalCount.safeParse(input.intervalCount);
  if (!interval.success || !count.success) {
    return null;
  }
  if (interval.data === "year") {
    return "yearly";
  }
  if (interval.data === "month" && count.data > 1) {
    return "multi_month";
  }
  return "monthly_or_shorter";
}

/**
 * Build stable reminders for one upcoming Stripe renewal. The host owns the
 * chosen lead times; core validates plan eligibility and derives delivery keys.
 */
export function stripeSubscriptionReminderSchedule(input: {
  subscriptionId: string;
  recurring: { interval: unknown; intervalCount: unknown };
  renewalAt: unknown;
  reminderDays: unknown;
}) {
  const subscriptionId = z
    .string()
    .regex(/^sub_[A-Za-z0-9]{1,128}$/)
    .safeParse(input.subscriptionId);
  const group = stripeSubscriptionReminderGroup(input.recurring);
  const renewalAt = unixSeconds.safeParse(input.renewalAt);
  const days = z.array(leadDays).min(1).max(2).safeParse(input.reminderDays);
  if (!subscriptionId.success || !group || !renewalAt.success || !days.success) {
    return null;
  }
  if (new Set(days.data).size !== days.data.length) {
    return null;
  }
  const [firstDay, secondDay] = days.data;
  if (
    days.data.length === 2 &&
    firstDay !== undefined &&
    secondDay !== undefined &&
    firstDay <= secondDay
  ) {
    return null;
  }
  if (days.data.length === 2 && group === "monthly_or_shorter") {
    return null;
  }
  return days.data
    .map((daysBefore, index) => {
      const sequence = index === 0 ? 1 : 2;
      const digest = createHash("sha256")
        .update(
          JSON.stringify([
            "stripe-subscription-renewal-reminder-v1",
            subscriptionId.data,
            renewalAt.data,
            sequence,
          ]),
        )
        .digest("hex");
      return {
        idempotencyKey: `tancommerce-subscription-reminder-${digest}`,
        leadDays: daysBefore,
        dueAt: (renewalAt.data - daysBefore * 86_400) * 1000,
        renewalAt: renewalAt.data * 1000,
        sequence,
      } satisfies StripeSubscriptionReminder;
    })
    .sort((left, right) => left.sequence - right.sequence);
}

/** Reconcile the durable schedule for the current provider-confirmed renewal. */
export async function syncStripeSubscriptionReminderSchedule(input: {
  scope: { account: string; livemode: boolean };
  subscriptionId: string;
  customerId: string;
  signupId: string;
  email: string;
  billingCountrySnapshot?: string;
  recurring: { interval: unknown; intervalCount: unknown };
  renewalAt: unknown;
  policy: StripeSubscriptionReminderPolicy;
  enabled?: boolean;
}) {
  const group = stripeSubscriptionReminderGroup(input.recurring);
  const email = z.email().max(254).safeParse(input.email);
  const key = accountKey(input.scope);
  const schedule =
    input.enabled !== false && group && email.success
      ? stripeSubscriptionReminderSchedule({
          subscriptionId: input.subscriptionId,
          recurring: input.recurring,
          renewalAt: input.renewalAt,
          reminderDays:
            input.policy[group] === undefined
              ? []
              : Array.isArray(input.policy[group])
                ? input.policy[group]
                : [input.policy[group]],
        })
      : null;
  const storage = await getCheckoutStorage();
  const validEmail = email.success ? email.data : null;
  return storage.transaction(async (transaction) => {
    if (!transaction.lockCollection) {
      throw new CmsError(
        "Subscription reminder scheduling requires collection locks.",
        "NOT_CONFIGURED",
      );
    }
    await transaction.lockCollection(collection);
    const active = await transaction.queryDocuments({
      collections: [collection],
      where: [
        { field: "accountKey", value: key, scalar: true },
        { field: "stripeSubscriptionId", value: input.subscriptionId, scalar: true },
        { field: "status", op: "in", value: ["queued", "sending"], scalar: true },
      ],
      limit: 200,
    });
    const desired = new Map(
      (schedule ?? []).map((reminder) => [reminderRecordId(reminder), reminder]),
    );
    for (const existing of active.items as Array<StoredReminder>) {
      const parsed = reminderDocument.safeParse(existing.doc);
      if (!parsed.success || parsed.data.accountKey !== key) {
        continue;
      }
      const replacement = desired.get(existing.id);
      if (!replacement) {
        await writeReminder(transaction, existing.id, existing, {
          ...parsed.data,
          status: "cancelled",
          leaseUntil: undefined,
          nextAttemptAt: undefined,
        });
        continue;
      }
      desired.delete(existing.id);
      if (parsed.data.status === "sending" && (parsed.data.leaseUntil ?? 0) > Date.now()) {
        continue;
      }
      await writeReminder(transaction, existing.id, existing, {
        ...parsed.data,
        stripeCustomerId: input.customerId,
        signupId: input.signupId,
        email: email.success ? email.data : parsed.data.email,
        billingCountrySnapshot: input.billingCountrySnapshot,
        dueAt: replacement.dueAt,
        leadDays: replacement.leadDays,
        idempotencyKey: replacement.idempotencyKey,
        status: "queued",
        nextAttemptAt: undefined,
        leaseUntil: undefined,
      });
    }
    for (const [id, reminder] of desired) {
      const row = await transaction.getDocument(collection, id);
      const previous = row && !row.deletedAt ? reminderDocument.safeParse(row.doc).data : undefined;
      if (!validEmail) {
        continue;
      }
      if (previous?.status === "sent") {
        continue;
      }
      await writeReminder(transaction, id, row, {
        published: false,
        reminderKey: id,
        accountKey: key,
        stripeSubscriptionId: input.subscriptionId,
        stripeCustomerId: input.customerId,
        signupId: input.signupId,
        email: validEmail,
        billingCountrySnapshot: input.billingCountrySnapshot,
        renewalAt: reminder.renewalAt,
        dueAt: reminder.dueAt,
        leadDays: reminder.leadDays,
        sequence: reminder.sequence,
        idempotencyKey: reminder.idempotencyKey,
        status: "queued",
        attempts: 0,
      });
    }
    return { scheduled: schedule?.length ?? 0, group };
  });
}

/** Queue one staff-requested notice. Each request ID is stable across transport retries. */
export async function queueManualStripeCoolingOffNotice(input: {
  scope: { account: string; livemode: boolean };
  subscriptionId: string;
  customerId: string;
  signupId: string;
  email: string;
  billingCountrySnapshot?: string;
  renewalAt: unknown;
  requestId: string;
  requestedBy: string;
  now?: number;
}) {
  const subscriptionId = z
    .string()
    .regex(/^sub_[A-Za-z0-9]{1,128}$/)
    .parse(input.subscriptionId);
  const customerId = z
    .string()
    .regex(/^cus_[A-Za-z0-9]{1,128}$/)
    .parse(input.customerId);
  const signupId = z.uuid().parse(input.signupId);
  const email = z.email().max(254).parse(input.email);
  const requestId = z.uuid().parse(input.requestId);
  const requestedBy = createHash("sha256")
    .update(z.string().min(1).parse(input.requestedBy))
    .digest("hex");
  const billingCountrySnapshot = z
    .string()
    .regex(/^[A-Z]{2}$/)
    .safeParse(input.billingCountrySnapshot);
  const renewal = unixSeconds.parse(input.renewalAt) * 1000;
  const now = input.now ?? Date.now();
  if (!billingCountrySnapshot.success || billingCountrySnapshot.data !== "GB") {
    return { status: "unsupported" as const, reason: "billing_country_unverified" as const };
  }
  if (!Number.isSafeInteger(now) || renewal <= now) {
    return { status: "unsupported" as const, reason: "renewal_not_upcoming" as const };
  }
  const key = accountKey(input.scope);
  const digest = createHash("sha256")
    .update(
      JSON.stringify([
        "stripe-manual-cooling-off-v1",
        input.scope.account,
        input.scope.livemode,
        subscriptionId,
        renewal,
        requestId,
      ]),
    )
    .digest("hex");
  const reminderId = digest;
  const idempotencyKey = `tancommerce-subscription-reminder-${digest}`;
  const storage = await getCheckoutStorage();
  return storage.transaction(async (transaction) => {
    if (!transaction.lockCollection) {
      throw new CmsError("Manual cooling-off notices require collection locks.", "NOT_CONFIGURED");
    }
    await transaction.lockCollection(collection);
    const current = await transaction.getDocument(collection, reminderId);
    const previousRequest =
      current && !current.deletedAt ? reminderDocument.safeParse(current.doc).data : undefined;
    if (previousRequest) {
      return previousRequest.status === "sent"
        ? { status: "sent" as const, reminderId, reused: true }
        : previousRequest.status === "queued" || previousRequest.status === "sending"
          ? { status: "queued" as const, reminderId, reused: true }
          : { status: "unsupported" as const, reason: "request_already_closed" as const };
    }
    const priorRows = await transaction.queryDocuments({
      collections: [collection],
      where: [
        { field: "accountKey", value: key, scalar: true },
        { field: "stripeSubscriptionId", value: subscriptionId, scalar: true },
        { field: "renewalAt", value: renewal, scalar: true },
      ],
      limit: 400,
    });
    const pendingManual = priorRows.items.flatMap((item) => {
      const parsed = reminderDocument.safeParse(item.doc);
      return parsed.success &&
        parsed.data.manualCoolingOff &&
        (parsed.data.status === "queued" || parsed.data.status === "sending")
        ? [item.id]
        : [];
    })[0];
    if (pendingManual) {
      return { status: "queued" as const, reminderId: pendingManual, reused: true };
    }
    const priorDeadline = priorRows.items
      .flatMap((item) => {
        const parsed = reminderDocument.safeParse(item.doc);
        if (!parsed.success) {
          return [];
        }
        const deadline = parsed.data.coolingOffDeadlineAt;
        return deadline !== undefined && deadline > 0 ? [deadline] : [];
      })
      .sort((left, right) => left - right)[0];
    if (priorDeadline !== undefined && priorDeadline <= now) {
      return { status: "unsupported" as const, reason: "cooling_off_period_closed" as const };
    }
    await writeReminder(transaction, reminderId, current, {
      published: false,
      reminderKey: reminderId,
      accountKey: key,
      stripeSubscriptionId: subscriptionId,
      stripeCustomerId: customerId,
      signupId,
      email,
      billingCountrySnapshot: billingCountrySnapshot.data,
      renewalAt: renewal,
      dueAt: now,
      leadDays: 1,
      sequence: 1,
      idempotencyKey,
      status: "queued",
      attempts: 0,
      manualCoolingOff: true,
      requestedBy,
      ...(priorDeadline ? { coolingOffDeadlineAt: priorDeadline } : null),
    });
    return { status: "queued" as const, reminderId, reused: false };
  });
}

/** Process due reminders after verifying the current Stripe renewal and invoice preview. */
export async function processDueStripeSubscriptionReminders(input: {
  stripe: Pick<Stripe, "subscriptions" | "invoices" | "paymentMethods">;
  scope: { account: string; livemode: boolean };
  contactEmail: string;
  ukCoolingOffEnabled?: boolean;
  manageSubscriptionUrl: (signupId: string) => string | Promise<string>;
  now?: number;
  limit?: number;
  reminderId?: string;
  formatDate?: (timestamp: number) => string;
}) {
  const now = input.now ?? Date.now();
  const limit = z.number().int().min(1).max(100).catch(25).parse(input.limit);
  const contactEmail = z.email().max(254).safeParse(input.contactEmail);
  if (!contactEmail.success) {
    return { sent: 0, retried: 0, skipped: 0, unavailable: "store_contact_email" as const };
  }
  const key = accountKey(input.scope);
  const storage = await getCheckoutStorage();
  const page = await storage.queryDocuments({
    collections: [collection],
    where: [
      { field: "accountKey", value: key, scalar: true },
      { field: "status", op: "in", value: ["queued", "sending"], scalar: true },
    ],
    sort: { field: "dueAt", dir: "asc" },
    limit: Math.min(limit * 4, 400),
  });
  const candidates = page.items
    .filter((item) => !input.reminderId || item.id === input.reminderId)
    .flatMap((item) => {
      const parsed = reminderDocument.safeParse(item.doc);
      if (!parsed.success || parsed.data.dueAt > now || parsed.data.renewalAt <= now) {
        return [];
      }
      const eligible =
        parsed.data.status === "queued"
          ? (parsed.data.nextAttemptAt ?? 0) <= now
          : (parsed.data.leaseUntil ?? 0) <= now;
      return eligible ? [{ id: item.id, doc: parsed.data }] : [];
    })
    .slice(0, limit);
  const result = { sent: 0, retried: 0, skipped: 0 };
  for (const candidate of candidates) {
    const claim = await storage.transaction(async (transaction) => {
      if (!transaction.lockCollection) {
        throw new CmsError(
          "Subscription reminder delivery requires collection locks.",
          "NOT_CONFIGURED",
        );
      }
      await transaction.lockCollection(collection);
      const row = (await transaction.getDocument(
        collection,
        candidate.id,
      )) as StoredReminder | null;
      const parsed = reminderDocument.safeParse(row?.doc);
      if (!row || row.deletedAt || !parsed.success || parsed.data.accountKey !== key) {
        return null;
      }
      if (parsed.data.status === "queued" && (parsed.data.nextAttemptAt ?? 0) > now) {
        return null;
      }
      if (parsed.data.status === "sending" && (parsed.data.leaseUntil ?? 0) > now) {
        return null;
      }
      if (parsed.data.status !== "queued" && parsed.data.status !== "sending") {
        return null;
      }
      const claimed = {
        ...parsed.data,
        status: "sending" as const,
        attempts: parsed.data.attempts + 1,
        leaseUntil: now + 5 * 60_000,
        nextAttemptAt: undefined,
      };
      await writeReminder(transaction, candidate.id, row, claimed);
      return claimed;
    });
    if (!claim) {
      result.skipped += 1;
      continue;
    }
    let pendingCoolingOffDeadlineAt: number | undefined;
    try {
      const subscription = await input.stripe.subscriptions.retrieve(claim.stripeSubscriptionId);
      const item = subscription.items.data[0];
      const customer =
        typeof subscription.customer === "string"
          ? subscription.customer
          : subscription.customer.id;
      if (
        subscription.id !== claim.stripeSubscriptionId ||
        subscription.livemode !== input.scope.livemode ||
        subscription.metadata.tancommerceSignup !== claim.signupId ||
        customer !== claim.stripeCustomerId ||
        subscription.collection_method !== "charge_automatically" ||
        !["active", "trialing"].includes(subscription.status) ||
        subscription.cancel_at ||
        subscription.cancel_at_period_end ||
        subscription.pause_collection ||
        subscription.items.has_more ||
        subscription.items.data.length !== 1 ||
        item?.current_period_end * 1000 !== claim.renewalAt
      ) {
        await finishReminder(storage, candidate.id, key, claim, { status: "cancelled" });
        result.skipped += 1;
        continue;
      }
      const preview = await input.stripe.invoices.createPreview({
        customer,
        subscription: subscription.id,
      });
      const linked = preview.parent?.subscription_details?.subscription;
      if (
        preview.livemode !== input.scope.livemode ||
        (typeof preview.customer === "string" ? preview.customer : preview.customer?.id) !==
          customer ||
        (typeof linked === "string" ? linked : linked?.id) !== subscription.id ||
        !Number.isSafeInteger(preview.amount_due) ||
        preview.amount_due < 0 ||
        !/^[a-z]{3}$/.test(preview.currency)
      ) {
        throw new Error("Stripe renewal preview does not match the subscription reminder.");
      }
      const paymentMethod = preview.default_payment_method ?? subscription.default_payment_method;
      const method =
        typeof paymentMethod === "string"
          ? await input.stripe.paymentMethods.retrieve(paymentMethod)
          : paymentMethod;
      if (
        !method ||
        method.livemode !== input.scope.livemode ||
        (typeof method.customer === "string" ? method.customer : method.customer?.id) !== customer
      ) {
        throw new Error("Stripe payment method could not be verified for the subscription.");
      }
      const methodLabel = method.card
        ? `${method.card.brand} ending in ${method.card.last4}`
        : method.type;
      const manageUrl = new URL(await input.manageSubscriptionUrl(claim.signupId));
      if (manageUrl.protocol !== "https:" || manageUrl.username || manageUrl.password) {
        throw new Error("Subscription management URL must be a public HTTPS URL.");
      }
      const nextPaymentDate =
        input.formatDate?.(claim.renewalAt) ?? new Date(claim.renewalAt).toISOString();
      const amount = formatMoney({
        amount: preview.amount_due,
        currency: preview.currency.toUpperCase(),
      });
      const increase = await stripeRecurringPriceIncrease({
        stripe: input.stripe,
        subscription,
        preview,
        customerId: customer,
        livemode: input.scope.livemode,
      });
      const increaseText = increase
        ? ` The recurring amount increased from ${formatMoney({ amount: increase.previousAmount, currency: increase.currency.toUpperCase() })} to ${formatMoney({ amount: increase.amount, currency: increase.currency.toUpperCase() })}.`
        : "";
      const trialEnding =
        subscription.status === "trialing" && subscription.trial_end === claim.renewalAt / 1000;
      const coolingOffEligible = stripeCoolingOffNoticeEligible({
        enabled: input.ukCoolingOffEnabled === true || claim.manualCoolingOff === true,
        billingCountrySnapshot: claim.billingCountrySnapshot,
        sequence: claim.sequence,
        subscriptionStartDate: subscription.start_date,
        paymentMethodType: method.type,
        recurring: {
          interval: item.price?.recurring?.interval,
          intervalCount: item.price?.recurring?.interval_count,
        },
        trialEnding,
        discountedPriceIncrease: Boolean(increase && increase.previousDiscount > 0),
      });
      if (claim.manualCoolingOff && !coolingOffEligible) {
        await finishReminder(storage, candidate.id, key, claim, { status: "skipped" });
        result.skipped += 1;
        continue;
      }
      const latestClaim = reminderDocument.safeParse(
        (await storage.getDocument(collection, candidate.id))?.doc,
      );
      if (
        !latestClaim.success ||
        latestClaim.data.status !== "sending" ||
        latestClaim.data.accountKey !== key ||
        latestClaim.data.attempts !== claim.attempts ||
        (latestClaim.data.leaseUntil ?? 0) <= Date.now()
      ) {
        result.skipped += 1;
        continue;
      }
      const adapter = getMailAdapter();
      if (adapter === noopMailAdapter) {
        throw new Error("Subscription reminder mail adapter is unavailable.");
      }
      const deliveryAt = input.now ?? Date.now();
      const coolingOffDeadlineAt = coolingOffEligible
        ? claim.coolingOffDeadlineAt || deliveryAt + 14 * 86_400_000
        : undefined;
      const coolingOffDeadline = coolingOffDeadlineAt
        ? (input.formatDate?.(coolingOffDeadlineAt) ?? new Date(coolingOffDeadlineAt).toISOString())
        : undefined;
      const coolingOffText = coolingOffDeadlineAt
        ? claim.coolingOffDeadlineAt
          ? ` UK cooling-off notice: you may cancel for a refund until ${coolingOffDeadline}. This resend keeps the original deadline unchanged.`
          : ` UK cooling-off notice: you may cancel for a refund until ${coolingOffDeadline}.`
        : "";
      await adapter.send({
        to: claim.email,
        subject: coolingOffDeadline
          ? `UK cooling-off notice: cancel for a refund by ${coolingOffDeadline}`
          : trialEnding
            ? "Your free trial is ending"
            : "Upcoming subscription payment",
        text: trialEnding
          ? `Your free trial ends on ${nextPaymentDate}. Your first subscription payment of ${amount} is scheduled for that date. Payment method: ${methodLabel}.${coolingOffText} Manage or cancel your subscription: ${manageUrl.href}. Store contact: ${contactEmail.data}.`
          : `Your subscription payment of ${amount} is scheduled for ${nextPaymentDate}.${increaseText} Payment method: ${methodLabel}.${coolingOffText} Manage or cancel your subscription: ${manageUrl.href}. Store contact: ${contactEmail.data}.`,
        idempotencyKey: claim.idempotencyKey,
      });
      pendingCoolingOffDeadlineAt = coolingOffDeadlineAt;
      await finishReminder(storage, candidate.id, key, claim, {
        status: "sent",
        sentAt: deliveryAt,
        coolingOffDeadlineAt,
      });
      result.sent += 1;
    } catch {
      const delay = Math.min(60 * 60_000, 60_000 * 2 ** Math.min(claim.attempts - 1, 6));
      await finishReminder(storage, candidate.id, key, claim, {
        status: "queued",
        nextAttemptAt: now + delay,
        coolingOffDeadlineAt: pendingCoolingOffDeadlineAt ?? claim.coolingOffDeadlineAt,
      });
      result.retried += 1;
    }
  }
  return result;
}

async function finishReminder(
  storage: Awaited<ReturnType<typeof getCheckoutStorage>>,
  id: string,
  account: string,
  claim: ReminderDocument,
  patch: Partial<ReminderDocument>,
) {
  await storage.transaction(async (transaction) => {
    if (!transaction.lockCollection) {
      throw new CmsError(
        "Subscription reminder completion requires collection locks.",
        "NOT_CONFIGURED",
      );
    }
    await transaction.lockCollection(collection);
    const row = (await transaction.getDocument(collection, id)) as StoredReminder | null;
    const parsed = reminderDocument.safeParse(row?.doc);
    if (
      !row ||
      row.deletedAt ||
      !parsed.success ||
      parsed.data.accountKey !== account ||
      parsed.data.status !== "sending" ||
      parsed.data.attempts !== claim.attempts
    ) {
      return;
    }
    await writeReminder(transaction, id, row, {
      ...parsed.data,
      ...patch,
      leaseUntil: undefined,
      ...(patch.status === "sent" ? { nextAttemptAt: undefined } : null),
    });
  });
}
