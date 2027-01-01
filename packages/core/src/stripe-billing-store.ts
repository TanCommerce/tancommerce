import {
  findStripeRefundInvoice,
  readStripeInvoiceRefundTotal,
} from "./stripe-subscription-refunds.ts";
import { stripeSubscriptionCursor } from "./stripe-subscription-cursor.ts";
import {
  parseStripeSubscriptionReminderPolicy,
  processDueStripeSubscriptionReminders,
  queueManualStripeCoolingOffNotice,
  syncStripeSubscriptionReminderSchedule,
} from "./stripe-subscription-reminders.ts";
import type { StripeSubscriptionReminderPolicy } from "./stripe-subscription-reminders.ts";
import { loadStripeSubscriptionReminderSettings } from "./stripe-subscription-reminder-settings.ts";
import { createHash } from "node:crypto";
import { commitDocument, systemContext } from "@tanstack/cms-core/server";
import Stripe from "stripe";
import { z } from "zod";
import { getCheckoutStorage } from "./checkout-store.ts";
import {
  readStripePastDueSubscriptions,
  readStripeRecurringRevenue,
} from "./stripe-recurring-revenue.ts";
import { stripeBillingRecordCollection } from "./collections/index.ts";
import {
  handleStripeSubscriptionWebhook,
  startStripeSubscription,
  stripeTrialDays,
} from "./stripe-subscriptions.ts";

const collection = stripeBillingRecordCollection.name;
const context = systemContext("persist Stripe storefront billing");
const signupSchema = z.object({
  owner: z.string().min(1),
  customerId: z.string().regex(/^cus_[a-zA-Z0-9]+$/),
  /** Host-sourced billing country captured from its validated checkout state. */
  billingCountrySnapshot: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{2}$/)
    .optional(),
  priceId: z.string().regex(/^price_[a-zA-Z0-9]+$/),
  approvedPriceIds: z.array(z.string().regex(/^price_[a-zA-Z0-9]+$/)).optional(),
  trialDays: stripeTrialDays,
  email: z.email(),
  startedAt: z.number(),
  successUrl: z.url({ protocol: /^https$/ }),
  cancelUrl: z.url({ protocol: /^https$/ }),
  subscriptionId: z
    .string()
    .regex(/^sub_[a-zA-Z0-9]+$/)
    .optional(),
});
type Signup = z.infer<typeof signupSchema>;
type Scope = { account: string; livemode: boolean };

function key(scope: Scope, kind: string, id: string) {
  return createHash("sha256")
    .update(JSON.stringify([scope.account, scope.livemode, kind, id]))
    .digest("hex");
}

async function getRow(id: string) {
  const storage = await getCheckoutStorage();
  return storage.getDocument(collection, id);
}

export async function hasStripeBillingSubscription(
  scope: Scope,
  subscriptionId: string,
  customerId: string,
) {
  const row = await getRow(key(scope, "subscription", subscriptionId));
  return (
    row?.doc.published === false &&
    !row.deletedAt &&
    z
      .object({
        stripeSubscriptionId: z.literal(subscriptionId),
        stripeCustomerId: z.literal(customerId),
        owner: z.string().min(1),
      })
      .safeParse(row.doc.data).success
  );
}

const billingTimestamp = z.int().positive().max(253_402_300_799).optional();
const billingDetailsSchema = z.object({
  status: z.string(),
  trialEnd: billingTimestamp,
  periodEnd: billingTimestamp,
  cancelAt: billingTimestamp,
  cancelAtPeriodEnd: z.boolean().optional(),
  collectionPaused: z.boolean().optional(),
  collectionResumesAt: billingTimestamp,
  selfServicePaused: z.boolean().optional(),
});

type BillingState =
  | Signup
  | {
      owner: string;
      stripeSubscriptionId: string;
      stripeCustomerId: string;
      stripePriceId: string;
      status: string;
      cancelAtPeriodEnd: boolean;
      trialEnd?: number;
      periodEnd?: number;
      cancelAt?: number;
      collectionPaused: boolean;
      collectionResumesAt?: number;
      selfServicePaused: boolean;
    }
  | {
      stripeSubscriptionId: string;
      stripeInvoiceId: string;
      status: Stripe.Invoice.Status | null;
      currency: string;
      amountDue: number;
      amountPaid: number;
      amountRefunded?: number;
    };

async function save(id: string, data: BillingState, revision: number) {
  await commitDocument(
    collection,
    id,
    { published: false, recordKey: id, data },
    {
      ctx: context,
      expectedRevision: revision,
      expectedPendingVersion: 0,
    },
  );
}

export async function startStorefrontStripeSubscription(
  stripe: Pick<Stripe, "checkout">,
  scope: Scope,
  input: Omit<Signup, "startedAt" | "subscriptionId"> & { requestId: string },
) {
  const requestId = z.uuid().parse(input.requestId);
  const id = key(scope, "signup", requestId);
  const saved = await getRow(id);
  const proposed = signupSchema.parse({ ...input, startedAt: Date.now() });
  const signup = saved ? signupSchema.parse(saved.doc.data) : proposed;
  if (
    signup.subscriptionId ||
    signup.owner !== proposed.owner ||
    signup.customerId !== proposed.customerId ||
    signup.billingCountrySnapshot !== proposed.billingCountrySnapshot ||
    signup.priceId !== proposed.priceId ||
    signup.trialDays !== proposed.trialDays ||
    signup.email !== proposed.email ||
    signup.successUrl !== proposed.successUrl ||
    signup.cancelUrl !== proposed.cancelUrl ||
    Date.now() - signup.startedAt >= 23 * 60 * 60 * 1000
  ) {
    throw new Error("Subscription signup could not be reused.");
  }
  if (!saved) {
    await save(id, signup, 0);
  }
  return startStripeSubscription(stripe, { ...signup, requestId });
}

function customerId(customer: Stripe.Subscription["customer"]) {
  return typeof customer === "string" ? customer : customer.id;
}

function matchesSignupPrice(signup: Signup, price: string | undefined) {
  return price === signup.priceId || Boolean(price && signup.approvedPriceIds?.includes(price));
}

const planQuantity = z.int().positive();

function eligiblePlanItem(subscription: Stripe.Subscription) {
  const item = subscription.items.data[0];
  const quantity = planQuantity.safeParse(item?.quantity).data;
  if (
    subscription.status !== "active" ||
    subscription.schedule ||
    subscription.pending_update ||
    subscription.pause_collection ||
    subscription.cancel_at ||
    subscription.cancel_at_period_end ||
    !item ||
    quantity === undefined ||
    item.price.billing_scheme !== "per_unit" ||
    item.price.transform_quantity ||
    item.price.recurring?.usage_type !== "licensed"
  ) {
    return null;
  }
  return { item, quantity };
}

function changesPlanInterval(current: Stripe.Price, next: Stripe.Price) {
  return (
    next.recurring?.interval !== current.recurring?.interval ||
    next.recurring?.interval_count !== current.recurring?.interval_count
  );
}

function resetsPlanBillingDate(current: Stripe.Price, next: Stripe.Price) {
  return (
    changesPlanInterval(current, next) ||
    (current.unit_amount === 0 && next.unit_amount !== null && next.unit_amount > 0)
  );
}

function compatiblePlan(
  current: Stripe.Price,
  next: Stripe.Price,
  livemode: boolean,
  allowIntervalChange: boolean,
) {
  return (
    next.active &&
    next.livemode === livemode &&
    next.currency === current.currency &&
    next.billing_scheme === "per_unit" &&
    !next.transform_quantity &&
    next.recurring?.usage_type === "licensed" &&
    (allowIntervalChange || !changesPlanInterval(current, next)) &&
    next.unit_amount !== null &&
    Number.isSafeInteger(next.unit_amount) &&
    next.unit_amount >= 0
  );
}

function matchesSignup(
  subscription: Stripe.Subscription,
  scope: Scope,
  signupId: string,
  signup: Signup,
) {
  return (
    subscription.id === signup.subscriptionId &&
    subscription.livemode === scope.livemode &&
    subscription.metadata.tancommerceSignup === signupId &&
    customerId(subscription.customer) === signup.customerId &&
    !subscription.items.has_more &&
    subscription.items.data.length === 1 &&
    matchesSignupPrice(signup, subscription.items.data[0]?.price.id)
  );
}

/** Verify an initial invoice against a signup saved before hosted Checkout started. */
export async function hasStripeBillingSignup(
  scope: Scope,
  subscription: Stripe.Subscription,
  invoiceCustomerId: string,
) {
  const requestId = z.uuid().safeParse(subscription.metadata.tancommerceSignup);
  if (!requestId.success) {
    return false;
  }
  const row = await getRow(key(scope, "signup", requestId.data));
  const signup = signupSchema.safeParse(row?.doc.data);
  return (
    row?.doc.published === false &&
    !row.deletedAt &&
    signup.success &&
    signup.data.customerId === invoiceCustomerId &&
    (!signup.data.subscriptionId || signup.data.subscriptionId === subscription.id) &&
    matchesSignup(subscription, scope, requestId.data, {
      ...signup.data,
      subscriptionId: subscription.id,
    })
  );
}

/** Read the provider state only for a subscription bound to this host account. */
export async function readStorefrontStripeRenewal(
  stripe: Pick<Stripe, "subscriptions">,
  scope: Scope,
  input: { owner: string; customerId: string; signupId: string },
) {
  const signupId = z.uuid().parse(input.signupId);
  const row = await getRow(key(scope, "signup", signupId));
  const signup = signupSchema.safeParse(row?.doc.data);
  if (
    !row ||
    row.deletedAt ||
    !signup.success ||
    signup.data.owner !== input.owner ||
    signup.data.customerId !== input.customerId ||
    !signup.data.subscriptionId
  ) {
    return null;
  }
  const subscription = await stripe.subscriptions.retrieve(signup.data.subscriptionId);
  if (!matchesSignup(subscription, scope, signupId, signup.data)) {
    throw new Error("Stripe subscription does not match its signup.");
  }
  return subscription;
}

function canScheduleCancellation(subscription: Stripe.Subscription) {
  return (
    ["active", "trialing"].includes(subscription.status) &&
    !subscription.schedule &&
    !subscription.pending_update &&
    (!subscription.cancel_at || subscription.cancel_at_period_end)
  );
}

/** Schedule cancellation or undo it while Stripe still considers the subscription active. */
export async function setStorefrontStripeCancellation(
  stripe: Pick<Stripe, "subscriptions">,
  scope: Scope,
  input: {
    owner: string;
    customerId: string;
    signupId: string;
    requestId: string;
    cancel: boolean;
    staffActor?: string;
  },
) {
  const requestId = z.uuid().parse(input.requestId);
  const current = await readStorefrontStripeRenewal(stripe, scope, input);
  if (!current || !canScheduleCancellation(current)) {
    return false;
  }
  if (current.cancel_at_period_end === input.cancel) {
    return true;
  }
  const attribution = input.staffActor
    ? JSON.stringify({
        actor: createHash("sha256").update(input.staffActor).digest("hex"),
        requestId,
        action: input.cancel ? "schedule-cancel" : "keep",
      })
    : undefined;
  await stripe.subscriptions.update(
    current.id,
    {
      cancel_at_period_end: input.cancel,
      ...(attribution ? { metadata: { tancommerceStaffCancellation: attribution } } : null),
    },
    {
      idempotencyKey: `tancommerce-cancel-${current.id}-${requestId}-${input.cancel}${attribution ? "-staff" : ""}`,
    },
  );
  const confirmed = await readStorefrontStripeRenewal(stripe, scope, input);
  if (
    !confirmed ||
    confirmed.cancel_at_period_end !== input.cancel ||
    (attribution && confirmed.metadata.tancommerceStaffCancellation !== attribution)
  ) {
    throw new Error("Stripe cancellation change could not be confirmed.");
  }
  return true;
}

function pauseMarker(signupId: string, resumesAt: number | null) {
  return resumesAt === null ? signupId : `${signupId}:${resumesAt}`;
}

function shopperPaused(subscription: Stripe.Subscription, requestId: string) {
  return (
    subscription.pause_collection?.behavior === "void" &&
    subscription.metadata.tancommercePause ===
      pauseMarker(requestId, subscription.pause_collection.resumes_at)
  );
}

function staffPaused(subscription: Stripe.Subscription, signupId: string) {
  return (
    subscription.pause_collection?.behavior === "void" &&
    subscription.metadata.tancommercePause ===
      `staff:${pauseMarker(signupId, subscription.pause_collection.resumes_at)}`
  );
}

function canChangeCollection(subscription: Stripe.Subscription, signupId: string, staff: boolean) {
  return (
    (subscription.status === "active" || (staff && subscription.status === "trialing")) &&
    !subscription.cancel_at &&
    !subscription.cancel_at_period_end &&
    !subscription.schedule &&
    !subscription.pending_update &&
    (!subscription.pause_collection ||
      shopperPaused(subscription, signupId) ||
      (staff && staffPaused(subscription, signupId)))
  );
}

/** Read Stripe again after taking the CMS revision used for the conditional write. */
export function createStripeBillingReconciler(
  stripe: Pick<Stripe, "subscriptions" | "invoices">,
  scope: Scope,
  refundTotal?: (invoice: Stripe.Invoice) => Promise<number | undefined>,
  reminderPolicy?: StripeSubscriptionReminderPolicy,
) {
  return async (
    notice: Stripe.Subscription,
    invoice?: Stripe.Invoice,
    refreshRefunds?: boolean,
  ) => {
    const requestId = z.uuid().safeParse(notice.metadata.tancommerceSignup);
    if (!requestId.success) {
      return null;
    }
    const bindingId = key(scope, "signup", requestId.data);
    const binding = await getRow(bindingId);
    const signup = signupSchema.safeParse(binding?.doc.data);
    if (!binding || binding.deletedAt || !signup.success) {
      return null;
    }

    if (signup.data.subscriptionId && signup.data.subscriptionId !== notice.id) {
      return null;
    }
    const id = key(scope, "subscription", notice.id);
    const saved = await getRow(id);
    const invoiceId = invoice ? key(scope, "invoice", invoice.id) : undefined;
    const savedInvoice = invoiceId ? await getRow(invoiceId) : null;
    const current = await stripe.subscriptions.retrieve(notice.id);
    if (
      current.id !== notice.id ||
      current.livemode !== scope.livemode ||
      current.metadata.tancommerceSignup !== requestId.data ||
      customerId(current.customer) !== signup.data.customerId ||
      current.items.has_more ||
      current.items.data.length !== 1 ||
      !matchesSignupPrice(signup.data, current.items.data[0]?.price.id)
    ) {
      return null;
    }
    const state = {
      owner: signup.data.owner,
      stripeSubscriptionId: current.id,
      stripeCustomerId: signup.data.customerId,
      stripePriceId: current.items.data[0]?.price.id ?? signup.data.priceId,
      status: current.status,
      cancelAtPeriodEnd: current.cancel_at_period_end,
      trialEnd: billingTimestamp.safeParse(current.trial_end).data,
      periodEnd: billingTimestamp.safeParse(current.items.data[0]?.current_period_end).data,
      cancelAt: billingTimestamp.safeParse(current.cancel_at).data,
      collectionPaused: Boolean(current.pause_collection),
      collectionResumesAt: billingTimestamp.safeParse(current.pause_collection?.resumes_at).data,
      selfServicePaused: shopperPaused(current, requestId.data),
    };
    if (!signup.data.subscriptionId) {
      await save(
        bindingId,
        { ...signup.data, subscriptionId: current.id },
        z.int().positive().parse(binding.doc._revision),
      );
    }
    await save(id, state, saved ? z.int().positive().parse(saved.doc._revision) : 0);
    const configuredReminderSettings = await loadStripeSubscriptionReminderSettings();
    const activeReminderPolicy =
      configuredReminderSettings.version === "0"
        ? reminderPolicy
        : configuredReminderSettings.policy;
    if (activeReminderPolicy) {
      const plan = current.items.data[0];
      await syncStripeSubscriptionReminderSchedule({
        scope,
        subscriptionId: current.id,
        customerId: signup.data.customerId,
        signupId: requestId.data,
        email: signup.data.email,
        billingCountrySnapshot: signup.data.billingCountrySnapshot,
        recurring: {
          interval: plan?.price.recurring?.interval,
          intervalCount: plan?.price.recurring?.interval_count,
        },
        renewalAt: plan?.current_period_end,
        policy: activeReminderPolicy,
        enabled:
          current.collection_method === "charge_automatically" &&
          ["active", "trialing"].includes(current.status) &&
          !current.cancel_at &&
          !current.cancel_at_period_end &&
          !current.pause_collection,
      });
    }
    if (invoice && invoiceId) {
      const latest = await stripe.invoices.retrieve(invoice.id);
      const linked = latest.parent?.subscription_details?.subscription;
      if (
        latest.id === invoice.id &&
        latest.livemode === scope.livemode &&
        (typeof linked === "string" ? linked : linked?.id) === current.id &&
        (typeof latest.customer === "string" ? latest.customer : latest.customer?.id) ===
          signup.data.customerId
      ) {
        const savedRefund = z
          .object({
            stripeSubscriptionId: z.literal(current.id),
            stripeInvoiceId: z.literal(latest.id),
            currency: z.literal(latest.currency),
            amountRefunded: z.int().nonnegative().max(latest.amount_paid).optional(),
          })
          .safeParse(savedInvoice?.doc.data).data?.amountRefunded;
        const refreshedRefund =
          refreshRefunds && refundTotal && latest.status === "paid"
            ? await refundTotal(latest)
            : undefined;
        const amountRefunded = refreshedRefund ?? savedRefund;
        await save(
          invoiceId,
          {
            stripeSubscriptionId: current.id,
            stripeInvoiceId: latest.id,
            status: latest.status,
            currency: latest.currency,
            amountDue: latest.amount_due,
            amountPaid: latest.amount_paid,
            amountRefunded,
          },
          savedInvoice ? z.int().positive().parse(savedInvoice.doc._revision) : 0,
        );
        if (latest.status === "paid" && latest.billing_reason === "subscription_create") {
          return {
            email: signup.data.email,
            invoiceUrl: latest.hosted_invoice_url ?? undefined,
            paidInvoiceKind: "signup" as const,
          };
        }
        if (
          latest.status === "paid" &&
          latest.billing_reason === "subscription_cycle" &&
          latest.amount_paid > 0
        ) {
          return {
            email: signup.data.email,
            invoiceUrl: latest.hosted_invoice_url ?? undefined,
            paidInvoiceKind: "renewal" as const,
          };
        }
        // The webhook's earlier read may be stale after a successful retry.
        if (latest.status === "open" && latest.hosted_invoice_url) {
          return { email: signup.data.email, invoiceUrl: latest.hosted_invoice_url };
        }
      }
    }
    return null;
  };
}

/** Configure a single Stripe account and a server-owned recurring Price. */
export function createStorefrontStripeBilling(options: {
  secretKey: string;
  webhookSecret: string;
  priceId: string;
  portalConfigurationId?: string;
  trialDays?: number;
  allowSelfServicePause?: boolean;
  /** Permit authorized hosts to end a Stripe subscription immediately. */
  allowStaffImmediateCancellation?: boolean;
  planChanges?: Array<{ priceId: string; label: string }>;
  allowImmediateCancellation?: boolean;
  planChangeProration?: "none" | "create_prorations" | "always_invoice";
  planChangeQuantityLimit?: number;
  allowPlanIntervalChanges?: boolean;
  allowPlanPaymentRecovery?: boolean;
  subscriptionReminders?: {
    policy: StripeSubscriptionReminderPolicy;
    contactEmail: string;
    manageSubscriptionUrl: (signupId: string) => string | Promise<string>;
    formatDate?: (timestamp: number) => string;
  };
}) {
  const apiKey = z
    .string()
    .regex(/^(?:sk|rk)_(?:test|live)_[A-Za-z0-9]+$/)
    .parse(options.secretKey);
  const priceId = signupSchema.shape.priceId.parse(options.priceId);
  const trialDays = stripeTrialDays.parse(options.trialDays);
  const subscriptionReminders = options.subscriptionReminders
    ? {
        ...options.subscriptionReminders,
        policy: parseStripeSubscriptionReminderPolicy(options.subscriptionReminders.policy),
        contactEmail: z.email().max(254).parse(options.subscriptionReminders.contactEmail),
      }
    : undefined;
  const changePlans = z
    .array(
      z.object({
        priceId: signupSchema.shape.priceId,
        label: z.string().trim().min(1).max(100),
      }),
    )
    .max(10)
    .parse(options.planChanges ?? []);
  const planChangeProration = z
    .enum(["none", "create_prorations", "always_invoice"])
    .default("none")
    .parse(options.planChangeProration);
  const quantityLimit = planQuantity.optional().parse(options.planChangeQuantityLimit);
  const allowIntervalChange = options.allowPlanIntervalChanges === true;
  const plansById = new Map(changePlans.map((plan) => [plan.priceId, plan.label]));
  const portalConfigurationId = z
    .string()
    .regex(/^bpc_[a-zA-Z0-9]+$/)
    .optional()
    .parse(options.portalConfigurationId);
  const webhookSecret = z.string().min(1).parse(options.webhookSecret.trim());
  const livemode = /^(?:sk|rk)_live_/.test(apiKey);
  const subscriptionCursor = stripeSubscriptionCursor(apiKey);
  const stripe = new Stripe(apiKey, {
    httpClient: Stripe.createFetchHttpClient(),
    timeout: 10_000,
  });
  async function scope() {
    const account = await stripe.accounts.retrieveCurrent();
    return { account: account.id, livemode };
  }
  async function changeCollection(
    account: Scope,
    binding: { owner: string; customerId: string; signupId: string },
    paused: boolean,
    resumesAt?: number,
    staff?: { actor: string; requestId: string },
  ) {
    const current = await readStorefrontStripeRenewal(stripe, account, binding);
    if (!current) {
      return "forbidden";
    }
    const signupId = binding.signupId;
    if (!canChangeCollection(current, signupId, Boolean(staff))) {
      return "unavailable";
    }
    if (
      paused &&
      current.pause_collection &&
      current.pause_collection.resumes_at !== (resumesAt ?? null)
    ) {
      return "unavailable";
    }
    const changed = Boolean(current.pause_collection) !== paused;
    const attribution =
      staff && changed
        ? JSON.stringify({
            actor: createHash("sha256").update(staff.actor).digest("hex"),
            requestId: staff.requestId,
            action: paused ? "pause" : "resume",
          })
        : undefined;
    if (changed) {
      const marker = pauseMarker(signupId, resumesAt ?? null);
      await stripe.subscriptions.update(
        current.id,
        {
          pause_collection: paused ? { behavior: "void", resumes_at: resumesAt } : "",
          metadata: {
            tancommercePause: paused ? (staff ? `staff:${marker}` : marker) : "",
            ...(attribution ? { tancommerceStaffCollection: attribution } : null),
          },
        },
        staff
          ? { idempotencyKey: `tancommerce-collection-${current.id}-${staff.requestId}-${paused}` }
          : undefined,
      );
    }
    const confirmed = await readStorefrontStripeRenewal(stripe, account, binding);
    if (
      !confirmed ||
      (paused
        ? !(shopperPaused(confirmed, signupId) || (staff && staffPaused(confirmed, signupId))) ||
          confirmed.pause_collection?.resumes_at !== (resumesAt ?? null)
        : confirmed.pause_collection) ||
      (attribution && confirmed.metadata.tancommerceStaffCollection !== attribution)
    ) {
      throw new Error("Stripe payment collection change could not be confirmed.");
    }
    await createStripeBillingReconciler(stripe, account)(confirmed);
    return "updated";
  }

  async function listInvoices(
    input: {
      owner: string;
      customerId: string;
      signupId: string;
      after?: string;
    },
    account: Scope,
    staff = false,
  ) {
    const subscription = await readStorefrontStripeRenewal(stripe, account, input);
    if (!subscription) {
      return null;
    }
    const belongsToSubscription = (invoice: Stripe.Invoice) => {
      const customer = invoice.customer;
      const parent = invoice.parent?.subscription_details?.subscription;
      return (
        invoice.livemode === livemode &&
        (typeof customer === "string" ? customer : customer?.id) === input.customerId &&
        (typeof parent === "string" ? parent : parent?.id) === subscription.id
      );
    };
    const cursor = z
      .string()
      .max(128)
      .regex(/^in_[A-Za-z0-9_]+$/);
    if (input.after !== undefined) {
      if (!cursor.safeParse(input.after).success) {
        return null;
      }
      const previous = await stripe.invoices.retrieve(input.after);
      if (previous.id !== input.after || !belongsToSubscription(previous)) {
        return null;
      }
    }
    const page = await stripe.invoices.list({
      customer: input.customerId,
      subscription: subscription.id,
      limit: 12,
      starting_after: input.after,
    });
    const invoices: Array<{
      number: string;
      createdAt: number;
      status: string;
      amount: number;
      amountRefunded?: number;
      currency: string;
      url: string | null;
    }> = [];
    for (const invoice of page.data) {
      const createdAt = billingTimestamp.safeParse(invoice.created).data;
      const url = URL.parse(invoice.hosted_invoice_url ?? "");
      const hostedUrl =
        url?.origin === "https://invoice.stripe.com" && !url.username && !url.password
          ? url.href
          : null;
      if (
        !belongsToSubscription(invoice) ||
        !invoice.number ||
        !invoice.status ||
        invoice.status === "draft" ||
        !createdAt ||
        !Number.isSafeInteger(invoice.total) ||
        !/^[a-z]{3}$/.test(invoice.currency) ||
        (!staff && !hostedUrl)
      ) {
        continue;
      }
      const row = await getRow(key(account, "invoice", invoice.id));
      const observed = z
        .object({
          stripeSubscriptionId: z.literal(subscription.id),
          stripeInvoiceId: z.literal(invoice.id),
          currency: z.literal(invoice.currency),
          amountRefunded: z.int().positive().max(invoice.amount_paid),
        })
        .safeParse(row?.doc.data);
      invoices.push({
        ...(row && !row.deletedAt && observed.success
          ? { amountRefunded: observed.data.amountRefunded }
          : null),
        number: invoice.number,
        createdAt,
        status: invoice.status,
        amount: invoice.total,
        currency: invoice.currency.toUpperCase(),
        url: hostedUrl,
      });
    }
    // Continue from the raw list, since a page may contain filtered draft invoices.
    const last = page.data.at(-1);
    const nextCursor =
      page.has_more && last && last.id !== input.after && belongsToSubscription(last)
        ? cursor.safeParse(last.id).data
        : undefined;
    return { invoices, hasMore: page.has_more, ...(nextCursor ? { nextCursor } : null) };
  }
  async function verifiedSignupId(account: Scope, subscription: Stripe.Subscription) {
    const requestId = z.uuid().safeParse(subscription.metadata.tancommerceSignup);
    if (!requestId.success || subscription.livemode !== account.livemode) {
      return null;
    }
    const row = await getRow(key(account, "signup", requestId.data));
    const signup = signupSchema.safeParse(row?.doc.data);
    return row &&
      !row.deletedAt &&
      signup.success &&
      signup.data.subscriptionId === subscription.id &&
      signup.data.customerId === customerId(subscription.customer) &&
      matchesSignupPrice(signup.data, subscription.items.data[0]?.price.id)
      ? requestId.data
      : null;
  }
  async function ownedSignup(account: Scope, owner: string, requestId: string) {
    const row = await getRow(key(account, "signup", z.uuid().parse(requestId)));
    const signup = signupSchema.safeParse(row?.doc.data);
    return row && !row.deletedAt && signup.success && signup.data.owner === owner
      ? signup.data
      : null;
  }
  async function details(
    owner: string,
    requestId: string,
  ): Promise<z.infer<typeof billingDetailsSchema> | null> {
    const account = await scope();
    const signup = await ownedSignup(account, owner, requestId);
    if (!signup) {
      return null;
    }
    if (!signup.subscriptionId) {
      return { status: "pending" };
    }
    const subscription = await getRow(key(account, "subscription", signup.subscriptionId));
    const state = z
      .object({ owner: z.string(), ...billingDetailsSchema.shape })
      .safeParse(subscription?.doc.data);
    if (!subscription || subscription.deletedAt || !state.success || state.data.owner !== owner) {
      return { status: "pending" };
    }
    const saved = billingDetailsSchema.parse(state.data);
    if (!saved.collectionResumesAt || saved.collectionResumesAt * 1000 > Date.now()) {
      return saved;
    }
    const current = await readStorefrontStripeRenewal(stripe, account, {
      owner,
      customerId: signup.customerId,
      signupId: requestId,
    }).catch(() => null);
    if (!current || current.pause_collection) {
      return saved;
    }
    return {
      ...saved,
      status: current.status,
      collectionPaused: false,
      collectionResumesAt: undefined,
      selfServicePaused: false,
    };
  }
  async function planPaymentUrl(
    subscription: Stripe.Subscription,
    expected?: { priceId: string; quantity: number | undefined },
  ) {
    const pendingItems = subscription.pending_update?.subscription_items;
    const item = pendingItems?.[0];
    const invoiceId =
      typeof subscription.latest_invoice === "string"
        ? subscription.latest_invoice
        : subscription.latest_invoice?.id;
    if (
      !options.allowPlanPaymentRecovery ||
      pendingItems?.length !== 1 ||
      !item ||
      item.id !== subscription.items.data[0]?.id ||
      !plansById.has(item.price.id) ||
      (expected && (item.price.id !== expected.priceId || item.quantity !== expected.quantity)) ||
      !invoiceId
    ) {
      return null;
    }
    const invoice = await stripe.invoices.retrieve(invoiceId);
    const parent = invoice.parent?.subscription_details?.subscription;
    const url = URL.parse(invoice.hosted_invoice_url ?? "");
    if (
      invoice.id !== invoiceId ||
      invoice.livemode !== livemode ||
      invoice.status !== "open" ||
      invoice.billing_reason !== "subscription_update" ||
      !invoice.customer ||
      customerId(invoice.customer) !== customerId(subscription.customer) ||
      (typeof parent === "string" ? parent : parent?.id) !== subscription.id ||
      url?.origin !== "https://invoice.stripe.com" ||
      url.username ||
      url.password
    ) {
      return null;
    }
    return url.href;
  }
  type PlanChangeInput = {
    owner: string;
    customerId: string;
    signupId: string;
    requestId: string;
    priceId: string;
    quantity?: number;
  };

  async function submitPlanChange(input: PlanChangeInput, allowPaymentRecovery: boolean) {
    if (!plansById.has(input.priceId)) {
      return false;
    }
    const requestId = z.uuid().parse(input.requestId);
    const account = await scope();
    const subscription = await readStorefrontStripeRenewal(stripe, account, input);
    if (subscription?.pending_update && allowPaymentRecovery) {
      const invoiceUrl = await planPaymentUrl(subscription, {
        priceId: input.priceId,
        quantity: input.quantity ?? subscription.items.data[0]?.quantity,
      });
      return invoiceUrl ? { invoiceUrl } : false;
    }
    const current = subscription && eligiblePlanItem(subscription);
    if (!subscription || !current) {
      return false;
    }
    const { item } = current;
    const quantity = input.quantity ?? current.quantity;
    if (
      !planQuantity.safeParse(quantity).success ||
      (quantity !== current.quantity && (quantityLimit === undefined || quantity > quantityLimit))
    ) {
      return false;
    }
    if (item.price.id !== input.priceId || quantity !== current.quantity) {
      const candidate = await stripe.prices.retrieve(input.priceId);
      if (
        candidate.id !== input.priceId ||
        !compatiblePlan(item.price, candidate, livemode, allowIntervalChange) ||
        !Number.isSafeInteger((candidate.unit_amount ?? 0) * quantity)
      ) {
        return false;
      }
      const id = key(account, "signup", input.signupId);
      const row = await getRow(id);
      const signup = signupSchema.safeParse(row?.doc.data);
      if (
        !row ||
        row.deletedAt ||
        !signup.success ||
        signup.data.owner !== input.owner ||
        signup.data.customerId !== input.customerId ||
        signup.data.subscriptionId !== subscription.id
      ) {
        return false;
      }
      if (!matchesSignupPrice(signup.data, candidate.id)) {
        await save(
          id,
          {
            ...signup.data,
            approvedPriceIds: [...(signup.data.approvedPriceIds ?? []), candidate.id],
          },
          z.int().positive().parse(row.doc._revision),
        );
      }
      const resetsBillingDate = resetsPlanBillingDate(item.price, candidate);
      await stripe.subscriptions.update(
        subscription.id,
        {
          ...(resetsBillingDate ? { billing_cycle_anchor: { type: "now" as const } } : null),
          items: [{ id: item.id, price: candidate.id, quantity }],
          proration_behavior: planChangeProration,
          ...(resetsBillingDate || planChangeProration === "always_invoice"
            ? {
                payment_behavior: allowPaymentRecovery
                  ? ("pending_if_incomplete" as const)
                  : ("error_if_incomplete" as const),
              }
            : null),
        },
        {
          idempotencyKey: `tancommerce-plan-${subscription.id}-${candidate.id}-${quantity}-${requestId}`,
        },
      );
    }
    const confirmed = await readStorefrontStripeRenewal(stripe, account, input);
    if (confirmed?.pending_update && allowPaymentRecovery) {
      const invoiceUrl = await planPaymentUrl(confirmed, { priceId: input.priceId, quantity });
      if (invoiceUrl) {
        return { invoiceUrl };
      }
    }
    const confirmedItem = confirmed?.items.data[0];
    if (
      !confirmed ||
      confirmedItem?.price.id !== input.priceId ||
      confirmedItem.quantity !== quantity
    ) {
      throw new Error("Stripe plan change could not be confirmed.");
    }
    await createStripeBillingReconciler(stripe, account)(confirmed);
    return true;
  }

  async function ownsSubscription(
    account: Awaited<ReturnType<typeof scope>>,
    subscription: Stripe.Subscription,
  ) {
    const requestId = z.uuid().safeParse(subscription.metadata.tancommerceSignup);
    if (!requestId.success || subscription.livemode !== account.livemode) {
      return false;
    }
    const row = await getRow(key(account, "signup", requestId.data));
    const signup = signupSchema.safeParse(row?.doc.data);
    return Boolean(
      row &&
      !row.deletedAt &&
      signup.success &&
      signup.data.subscriptionId === subscription.id &&
      signup.data.customerId === customerId(subscription.customer) &&
      matchesSignupPrice(signup.data, subscription.items.data[0]?.price.id),
    );
  }

  return {
    portalEnabled: Boolean(portalConfigurationId),
    pauseEnabled: options.allowSelfServicePause === true,
    immediateCancellationEnabled: options.allowImmediateCancellation === true,
    trialDays,
    async openPortal(customerId: string, returnUrl: string) {
      if (!portalConfigurationId) {
        throw new Error("Stripe customer portal is not configured.");
      }
      const customer = signupSchema.shape.customerId.parse(customerId);
      const returnTo = signupSchema.shape.successUrl.parse(returnUrl);
      const config = await stripe.billingPortal.configurations.retrieve(portalConfigurationId);
      if (
        !config.active ||
        config.livemode !== livemode ||
        !config.features.payment_method_update.enabled ||
        !config.features.invoice_history.enabled ||
        !config.features.subscription_cancel.enabled
      ) {
        throw new Error("Stripe customer portal configuration is incomplete.");
      }
      const session = await stripe.billingPortal.sessions.create({
        customer,
        configuration: portalConfigurationId,
        return_url: returnTo,
      });
      return signupSchema.shape.successUrl.parse(session.url);
    },
    async signup(
      input: Omit<Signup, "priceId" | "trialDays" | "startedAt" | "subscriptionId"> & {
        requestId: string;
      },
    ) {
      return startStorefrontStripeSubscription(stripe, await scope(), {
        ...input,
        priceId,
        trialDays,
      });
    },
    details,
    async status(owner: string, requestId: string) {
      return (await details(owner, requestId))?.status ?? null;
    },
    async listShopperSubscriptions(
      owner: string,
      mappedCustomer: string,
      history = false,
      after?: string,
    ) {
      const customer = signupSchema.shape.customerId.parse(mappedCustomer);
      const account = await scope();
      const cursorScope = JSON.stringify([
        account.account,
        account.livemode,
        owner,
        customer,
        history,
      ]);
      const startingAfter =
        after === undefined ? undefined : subscriptionCursor.open(after, cursorScope);
      if (after !== undefined && !startingAfter) {
        throw new Error("The Stripe subscription page is unavailable.");
      }
      const page = await stripe.subscriptions.list({
        customer,
        limit: 100,
        status: history ? "canceled" : undefined,
        starting_after: startingAfter,
      });
      const subscriptions: Array<{ signupId: string; status: string; startedAt?: number }> = [];
      for (const subscription of page.data) {
        const id = z.uuid().safeParse(subscription.metadata.tancommerceSignup);
        if (
          !id.success ||
          (subscription.status === "canceled") !== history ||
          subscription.status === "incomplete_expired"
        ) {
          continue;
        }
        const signup = await ownedSignup(account, owner, id.data);
        if (
          signup?.customerId === customer &&
          matchesSignup(subscription, account, id.data, signup)
        ) {
          subscriptions.push({
            signupId: id.data,
            status: subscription.status,
            startedAt: billingTimestamp.safeParse(subscription.start_date).data,
          });
        }
      }
      const last = page.data.at(-1);
      const nextCursor =
        page.has_more &&
        last &&
        last.id !== startingAfter &&
        last.livemode === livemode &&
        customerId(last.customer) === customer
          ? subscriptionCursor.seal(last.id, cursorScope)
          : undefined;
      return { subscriptions, hasMore: page.has_more, ...(nextCursor ? { nextCursor } : null) };
    },
    async listShopperInvoices(input: {
      owner: string;
      customerId: string;
      signupId: string;
      after?: string;
    }) {
      const page = await listInvoices(input, await scope());
      return (
        page && {
          ...page,
          invoices: page.invoices.flatMap((invoice) =>
            invoice.url ? [{ ...invoice, url: invoice.url }] : [],
          ),
        }
      );
    },
    async listStaffInvoices(input: { signupId: string; after?: string }) {
      const account = await scope();
      const row = await getRow(key(account, "signup", z.uuid().parse(input.signupId)));
      const signup = signupSchema.safeParse(row?.doc.data);
      if (!row || row.deletedAt || !signup.success || !signup.data.subscriptionId) {
        return null;
      }
      const page = await listInvoices(
        { ...input, owner: signup.data.owner, customerId: signup.data.customerId },
        account,
        true,
      );
      if (!page) {
        return null;
      }
      return {
        ...page,
        invoices: page.invoices.map(
          ({ number, createdAt, status, amount, amountRefunded, currency }) => ({
            number,
            createdAt,
            status,
            amount,
            amountRefunded,
            currency,
          }),
        ),
      };
    },
    async renewal(input: { owner: string; customerId: string; signupId: string }): Promise<{
      cancelAtPeriodEnd: boolean;
      estimate?: { amount: number; currency: string };
    } | null> {
      const subscription = await readStorefrontStripeRenewal(stripe, await scope(), input);
      if (
        !subscription ||
        !["active", "trialing"].includes(subscription.status) ||
        subscription.schedule ||
        subscription.pending_update ||
        (subscription.cancel_at && !subscription.cancel_at_period_end)
      ) {
        return null;
      }
      const renewal = { cancelAtPeriodEnd: subscription.cancel_at_period_end };
      if (subscription.cancel_at_period_end || subscription.pause_collection) {
        return renewal;
      }
      const invoice = await stripe.invoices
        .createPreview({ customer: input.customerId, subscription: subscription.id })
        .catch(() => null);
      const billedCustomer = invoice?.customer;
      const billedSubscription = invoice?.parent?.subscription_details?.subscription;
      if (
        !invoice ||
        invoice.livemode !== livemode ||
        (typeof billedCustomer === "string" ? billedCustomer : billedCustomer?.id) !==
          input.customerId ||
        (typeof billedSubscription === "string" ? billedSubscription : billedSubscription?.id) !==
          subscription.id ||
        !/^[a-z]{3}$/.test(invoice.currency) ||
        !Number.isSafeInteger(invoice.amount_due) ||
        invoice.amount_due < 0
      ) {
        return renewal;
      }
      return {
        ...renewal,
        estimate: { currency: invoice.currency.toUpperCase(), amount: invoice.amount_due },
      };
    },
    async planOptions(input: { owner: string; customerId: string; signupId: string }) {
      if (!plansById.size) {
        return [];
      }
      const subscription = await readStorefrontStripeRenewal(stripe, await scope(), input);
      const current = subscription && eligiblePlanItem(subscription);
      if (!current) {
        return [];
      }
      const { item, quantity } = current;
      const plans: Array<{
        priceId: string;
        label: string;
        amount: number;
        currency: string;
        interval: string;
        intervalCount: number;
        proration: typeof planChangeProration;
        quantity: number;
        quantityLimit?: number;
        resetsBillingDate: boolean;
      }> = [];
      for (const [id, label] of plansById) {
        if (id === item.price.id && quantityLimit === undefined) {
          continue;
        }
        const candidate = await stripe.prices.retrieve(id);
        if (
          candidate.id === id &&
          compatiblePlan(item.price, candidate, livemode, allowIntervalChange) &&
          candidate.unit_amount !== null &&
          candidate.recurring
        ) {
          plans.push({
            priceId: id,
            label,
            amount: candidate.unit_amount,
            currency: candidate.currency.toUpperCase(),
            interval: candidate.recurring.interval,
            intervalCount: candidate.recurring.interval_count,
            proration: planChangeProration,
            resetsBillingDate: resetsPlanBillingDate(item.price, candidate),
            quantity,
            ...(quantityLimit !== undefined ? { quantityLimit } : null),
          });
        }
      }
      return plans;
    },
    async pendingPlanPayment(input: { owner: string; customerId: string; signupId: string }) {
      if (!options.allowPlanPaymentRecovery) {
        return null;
      }
      const subscription = await readStorefrontStripeRenewal(stripe, await scope(), input);
      return subscription ? planPaymentUrl(subscription) : null;
    },
    async changePlan(input: PlanChangeInput): Promise<boolean> {
      return (await submitPlanChange(input, false)) === true;
    },
    async requestPlanChange(input: PlanChangeInput) {
      return submitPlanChange(input, options.allowPlanPaymentRecovery === true);
    },
    async setCancellation(input: {
      owner: string;
      customerId: string;
      signupId: string;
      requestId: string;
      cancel: boolean;
    }) {
      return setStorefrontStripeCancellation(stripe, await scope(), input);
    },
    async cancelImmediately(input: { owner: string; customerId: string; signupId: string }) {
      if (options.allowImmediateCancellation !== true) {
        return false;
      }
      const account = await scope();
      const current = await readStorefrontStripeRenewal(stripe, account, input);
      if (!current || current.schedule || current.pending_update) {
        return false;
      }
      if (current.status !== "canceled") {
        if (current.status !== "active" && current.status !== "trialing") {
          return false;
        }
        await stripe.subscriptions.cancel(current.id, { invoice_now: false, prorate: false });
      }
      const confirmed = await readStorefrontStripeRenewal(stripe, account, input);
      if (confirmed?.status !== "canceled") {
        throw new Error("Stripe immediate cancellation could not be confirmed.");
      }
      await createStripeBillingReconciler(stripe, account)(confirmed);
      return true;
    },
    async setCollectionPaused(
      owner: string,
      requestId: string,
      customer: string,
      paused: boolean,
      resumesAt?: number,
    ) {
      if (options.allowSelfServicePause !== true) {
        return "forbidden";
      }
      if (
        resumesAt !== undefined &&
        (!paused ||
          !billingTimestamp.safeParse(resumesAt).success ||
          resumesAt * 1000 <= Date.now())
      ) {
        return "invalid-date";
      }
      const account = await scope();
      const binding = { owner, customerId: customer, signupId: requestId };
      return changeCollection(account, binding, paused, resumesAt);
    },
    async setStaffCollectionPaused(input: {
      actor: string;
      signupId: string;
      requestId: string;
      paused: boolean;
    }) {
      const account = await scope();
      const signupId = z.uuid().parse(input.signupId);
      const row = await getRow(key(account, "signup", signupId));
      const signup = signupSchema.safeParse(row?.doc.data);
      if (!row || row.deletedAt || !signup.success || !signup.data.subscriptionId) {
        return "forbidden";
      }
      return changeCollection(
        account,
        { owner: signup.data.owner, customerId: signup.data.customerId, signupId },
        input.paused,
        undefined,
        { actor: z.string().min(1).parse(input.actor), requestId: z.uuid().parse(input.requestId) },
      );
    },
    async setStaffCancellation(input: {
      actor: string;
      signupId: string;
      requestId: string;
      cancel: boolean;
    }) {
      const account = await scope();
      const row = await getRow(key(account, "signup", z.uuid().parse(input.signupId)));
      const signup = signupSchema.safeParse(row?.doc.data);
      if (!row || row.deletedAt || !signup.success || !signup.data.subscriptionId) {
        return false;
      }
      return setStorefrontStripeCancellation(stripe, account, {
        ...input,
        staffActor: z.string().min(1).parse(input.actor),
        owner: signup.data.owner,
        customerId: signup.data.customerId,
      });
    },
    async cancelStaffSubscriptionImmediately(input: {
      actor: string;
      signupId: string;
      requestId: string;
    }) {
      if (options.allowStaffImmediateCancellation !== true) {
        return false;
      }
      const account = await scope();
      const signupId = z.uuid().parse(input.signupId);
      const requestId = z.uuid().parse(input.requestId);
      const row = await getRow(key(account, "signup", signupId));
      const signup = signupSchema.safeParse(row?.doc.data);
      if (!row || row.deletedAt || !signup.success || !signup.data.subscriptionId) {
        return false;
      }
      const binding = { owner: signup.data.owner, customerId: signup.data.customerId, signupId };
      const current = await readStorefrontStripeRenewal(stripe, account, binding);
      if (!current) {
        return false;
      }
      const intent = JSON.stringify({
        actor: createHash("sha256").update(z.string().min(1).parse(input.actor)).digest("hex"),
        requestId,
      });
      if (current.status === "canceled") {
        if (current.metadata.tancommerceStaffEndIntent !== intent) {
          return false;
        }
        await createStripeBillingReconciler(stripe, account)(current);
        return true;
      }
      if (!canScheduleCancellation(current)) {
        return false;
      }
      await stripe.subscriptions.update(
        current.id,
        { metadata: { tancommerceStaffEndIntent: intent } },
        { idempotencyKey: `tancommerce-staff-end-${current.id}-${requestId}` },
      );
      await stripe.subscriptions.cancel(current.id, { invoice_now: false, prorate: false });
      const confirmed = await readStorefrontStripeRenewal(stripe, account, binding);
      if (
        confirmed?.status !== "canceled" ||
        confirmed.metadata.tancommerceStaffEndIntent !== intent
      ) {
        throw new Error("Immediate Stripe cancellation could not be confirmed.");
      }
      await createStripeBillingReconciler(stripe, account)(confirmed);
      return true;
    },
    async listStaffSubscriptions(input: {
      status?: Stripe.SubscriptionListParams.Status;
      cursor?: string;
    }) {
      const account = await scope();
      let after: string | undefined;
      if (input.cursor) {
        const row = await getRow(key(account, "signup", z.uuid().parse(input.cursor)));
        const signup = signupSchema.safeParse(row?.doc.data);
        if (!row || row.deletedAt || !signup.success || !signup.data.subscriptionId) {
          throw new Error("Unknown subscription page cursor.");
        }
        after = signup.data.subscriptionId;
      }
      const limit = 25;
      const items: Array<{
        signupId: string;
        status: string;
        collectionPaused: boolean;
        cancelAtPeriodEnd: boolean;
        canScheduleCancellation: boolean;
        canCancelImmediately: boolean;
        canChangeCollection: boolean;
        canRequestCoolingOffNotice: boolean;
        plan: string;
      }> = [];
      for (let page = 0; page < 10; page += 1) {
        const result = await stripe.subscriptions.list({
          status: input.status ?? "all",
          limit: 100,
          ...(after ? { starting_after: after } : null),
        });
        for (const subscription of result.data) {
          const signupId = await verifiedSignupId(account, subscription);
          if (!signupId) {
            continue;
          }
          if (items.length === limit) {
            return {
              items,
              nextCursor: items.at(-1)?.signupId ?? null,
              livemode: account.livemode,
            };
          }
          const price = subscription.items.data[0]?.price;
          const signupRow = await getRow(key(account, "signup", signupId));
          const signup = signupSchema.safeParse(signupRow?.doc.data);
          items.push({
            signupId,
            status: subscription.status,
            collectionPaused: Boolean(subscription.pause_collection),
            cancelAtPeriodEnd: subscription.cancel_at_period_end,
            canScheduleCancellation: canScheduleCancellation(subscription),
            canCancelImmediately:
              options.allowStaffImmediateCancellation === true &&
              canScheduleCancellation(subscription),
            canChangeCollection: canChangeCollection(subscription, signupId, true),
            canRequestCoolingOffNotice:
              Boolean(signup?.success && signup.data.billingCountrySnapshot === "GB") &&
              subscription.start_date >= Date.UTC(2027, 0, 1) / 1000 &&
              subscription.collection_method === "charge_automatically" &&
              ["active", "trialing"].includes(subscription.status) &&
              !subscription.cancel_at &&
              !subscription.cancel_at_period_end &&
              !subscription.pause_collection,
            plan: price?.nickname || price?.id || "",
          });
        }
        if (!result.has_more) {
          return { items, nextCursor: null, livemode: account.livemode };
        }
        const next = result.data.at(-1)?.id;
        if (!next || next === after) {
          break;
        }
        after = next;
      }
      throw new Error("Stripe subscriptions exceeded the report scan limit.");
    },
    async recurringRevenue() {
      const account = await scope();
      const report = await readStripeRecurringRevenue(stripe, async (subscription) =>
        Boolean(await verifiedSignupId(account, subscription)),
      );
      return { ...report, livemode: account.livemode };
    },
    async pastDueSubscriptions() {
      const account = await scope();
      const report = await readStripePastDueSubscriptions(stripe, (subscription) =>
        ownsSubscription(account, subscription),
      );
      return { ...report, livemode: account.livemode };
    },
    async processDueRenewalReminders(input: { now?: number; limit?: number } = {}) {
      if (!subscriptionReminders) {
        return { sent: 0, retried: 0, skipped: 0, unavailable: "not_configured" as const };
      }
      return processDueStripeSubscriptionReminders({
        stripe,
        scope: await scope(),
        contactEmail: subscriptionReminders.contactEmail,
        ukCoolingOffEnabled: (await loadStripeSubscriptionReminderSettings()).ukCoolingOffEnabled,
        manageSubscriptionUrl: subscriptionReminders.manageSubscriptionUrl,
        formatDate: subscriptionReminders.formatDate,
        ...input,
      });
    },
    webhook(request: Request) {
      return handleStripeSubscriptionWebhook(request, {
        stripe,
        webhookSecret,
        livemode,
        findRefundInvoice: (refundId) => findStripeRefundInvoice(stripe, refundId, livemode),
        async reconcile(subscription, invoice, refreshRefunds) {
          return createStripeBillingReconciler(
            stripe,
            await scope(),
            (latest) => readStripeInvoiceRefundTotal(stripe, latest),
            subscriptionReminders?.policy,
          )(subscription, invoice, refreshRefunds);
        },
      });
    },
    async sendManualCoolingOffNotice(input: {
      actor: string;
      signupId: string;
      requestId: string;
    }) {
      if (!subscriptionReminders) {
        return {
          status: "unavailable" as const,
          reason: "mail_or_reminder_host_unconfigured" as const,
        };
      }
      const account = await scope();
      const signupId = z.uuid().parse(input.signupId);
      const requestId = z.uuid().parse(input.requestId);
      const actor = z.string().min(1).parse(input.actor);
      const row = await getRow(key(account, "signup", signupId));
      const parsedSignup = signupSchema.safeParse(row?.doc.data);
      if (
        !row ||
        row.deletedAt ||
        row.doc.published !== false ||
        !parsedSignup.success ||
        !parsedSignup.data.subscriptionId ||
        !parsedSignup.data.billingCountrySnapshot
      ) {
        return {
          status: "unsupported" as const,
          reason: "verified_signup_or_country_missing" as const,
        };
      }
      const signup = parsedSignup.data;
      const subscriptionId = signupSchema.shape.subscriptionId
        .unwrap()
        .parse(signup.subscriptionId);
      const subscription = await stripe.subscriptions.retrieve(subscriptionId);
      if (
        !matchesSignup(subscription, account, signupId, signup) ||
        subscription.collection_method !== "charge_automatically" ||
        !["active", "trialing"].includes(subscription.status) ||
        subscription.cancel_at ||
        subscription.cancel_at_period_end ||
        subscription.pause_collection
      ) {
        return { status: "unsupported" as const, reason: "subscription_not_eligible" as const };
      }
      const renewalAt = subscription.items.data[0]?.current_period_end;
      const queued = await queueManualStripeCoolingOffNotice({
        scope: account,
        subscriptionId: subscription.id,
        customerId: signup.customerId,
        signupId,
        email: signup.email,
        billingCountrySnapshot: signup.billingCountrySnapshot,
        renewalAt,
        requestId,
        requestedBy: actor,
      });
      if (queued.status === "unsupported") {
        return queued;
      }
      if (queued.status === "sent") {
        return { status: "sent" as const, reused: true };
      }
      const result = await processDueStripeSubscriptionReminders({
        stripe,
        scope: account,
        contactEmail: subscriptionReminders.contactEmail,
        ukCoolingOffEnabled: true,
        manageSubscriptionUrl: subscriptionReminders.manageSubscriptionUrl,
        formatDate: subscriptionReminders.formatDate,
        reminderId: queued.reminderId,
      });
      if (result.sent === 1) {
        return { status: "sent" as const, reused: queued.reused };
      }
      if (result.retried === 1) {
        return { status: "queued" as const, reused: queued.reused };
      }
      if (result.skipped === 1) {
        return { status: "unsupported" as const, reason: "provider_evidence_changed" as const };
      }
      return { status: "queued" as const, reused: queued.reused };
    },
  };
}
