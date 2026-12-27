import { stripeSubscriptionCursor } from "./stripe-subscription-cursor.ts";
import { createHash } from "node:crypto";
import { commitDocument, systemContext } from "@tanstack/cms-core/server";
import Stripe from "stripe";
import { z } from "zod";
import { getCheckoutStorage } from "./checkout-store.ts";
import { readStripeRecurringRevenue } from "./stripe-recurring-revenue.ts";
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
  priceId: z.string().regex(/^price_[a-zA-Z0-9]+$/),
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
      status: Stripe.Subscription.Status;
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
    subscription.items.data[0]?.price.id === signup.priceId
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
  },
) {
  const requestId = z.uuid().parse(input.requestId);
  const current = await readStorefrontStripeRenewal(stripe, scope, input);
  if (
    !current ||
    !["active", "trialing"].includes(current.status) ||
    current.schedule ||
    current.pending_update ||
    (current.cancel_at && !current.cancel_at_period_end)
  ) {
    return false;
  }
  if (current.cancel_at_period_end === input.cancel) {
    return true;
  }
  await stripe.subscriptions.update(
    current.id,
    { cancel_at_period_end: input.cancel },
    { idempotencyKey: `tancommerce-cancel-${current.id}-${requestId}-${input.cancel}` },
  );
  const confirmed = await readStorefrontStripeRenewal(stripe, scope, input);
  if (!confirmed || confirmed.cancel_at_period_end !== input.cancel) {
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

/** Read Stripe again after taking the CMS revision used for the conditional write. */
export function createStripeBillingReconciler(
  stripe: Pick<Stripe, "subscriptions" | "invoices">,
  scope: Scope,
) {
  return async (notice: Stripe.Subscription, invoice?: Stripe.Invoice) => {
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
      current.items.data[0]?.price.id !== signup.data.priceId
    ) {
      return null;
    }
    const state = {
      owner: signup.data.owner,
      stripeSubscriptionId: current.id,
      stripeCustomerId: signup.data.customerId,
      stripePriceId: signup.data.priceId,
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
        await save(
          invoiceId,
          {
            stripeSubscriptionId: current.id,
            stripeInvoiceId: latest.id,
            status: latest.status,
            currency: latest.currency,
            amountDue: latest.amount_due,
            amountPaid: latest.amount_paid,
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
}) {
  const apiKey = z
    .string()
    .regex(/^(?:sk|rk)_(?:test|live)_[A-Za-z0-9]+$/)
    .parse(options.secretKey);
  const priceId = signupSchema.shape.priceId.parse(options.priceId);
  const trialDays = stripeTrialDays.parse(options.trialDays);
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
  return {
    portalEnabled: Boolean(portalConfigurationId),
    pauseEnabled: options.allowSelfServicePause === true,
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
      const subscription = await readStorefrontStripeRenewal(stripe, await scope(), input);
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
        currency: string;
        url: string;
      }> = [];
      for (const invoice of page.data) {
        const createdAt = billingTimestamp.safeParse(invoice.created).data;
        const url = URL.parse(invoice.hosted_invoice_url ?? "");
        if (
          !belongsToSubscription(invoice) ||
          !invoice.number ||
          !invoice.status ||
          invoice.status === "draft" ||
          !createdAt ||
          !Number.isSafeInteger(invoice.total) ||
          !/^[a-z]{3}$/.test(invoice.currency) ||
          url?.origin !== "https://invoice.stripe.com" ||
          url.username ||
          url.password
        ) {
          continue;
        }
        invoices.push({
          number: invoice.number,
          createdAt,
          status: invoice.status,
          amount: invoice.total,
          currency: invoice.currency.toUpperCase(),
          url: url.href,
        });
      }
      // Continue from the raw list, since a page may contain filtered draft invoices.
      const last = page.data.at(-1);
      const nextCursor =
        page.has_more && last && last.id !== input.after && belongsToSubscription(last)
          ? cursor.safeParse(last.id).data
          : undefined;
      return { invoices, hasMore: page.has_more, ...(nextCursor ? { nextCursor } : null) };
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
    async setCancellation(input: {
      owner: string;
      customerId: string;
      signupId: string;
      requestId: string;
      cancel: boolean;
    }) {
      return setStorefrontStripeCancellation(stripe, await scope(), input);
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
      const current = await readStorefrontStripeRenewal(stripe, account, binding);
      if (!current) {
        return "forbidden";
      }
      if (
        current.status !== "active" ||
        current.cancel_at ||
        current.cancel_at_period_end ||
        current.schedule ||
        current.pending_update ||
        (current.pause_collection && !shopperPaused(current, requestId))
      ) {
        return "unavailable";
      }
      if (
        paused &&
        current.pause_collection &&
        current.pause_collection.resumes_at !== (resumesAt ?? null)
      ) {
        return "unavailable";
      }
      if (Boolean(current.pause_collection) !== paused) {
        await stripe.subscriptions.update(current.id, {
          pause_collection: paused ? { behavior: "void", resumes_at: resumesAt } : "",
          metadata: { tancommercePause: paused ? pauseMarker(requestId, resumesAt ?? null) : "" },
        });
      }
      const confirmed = await readStorefrontStripeRenewal(stripe, account, binding);
      if (
        !confirmed ||
        (paused
          ? !shopperPaused(confirmed, requestId) ||
            confirmed.pause_collection?.resumes_at !== (resumesAt ?? null)
          : confirmed.pause_collection)
      ) {
        throw new Error("Stripe payment collection change could not be confirmed.");
      }
      await createStripeBillingReconciler(stripe, account)(confirmed);
      return "updated";
    },
    async recurringRevenue() {
      const account = await scope();
      const report = await readStripeRecurringRevenue(stripe, async (subscription) => {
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
          signup.data.priceId === subscription.items.data[0]?.price.id,
        );
      });
      return { ...report, livemode: account.livemode };
    },
    webhook(request: Request) {
      return handleStripeSubscriptionWebhook(request, {
        stripe,
        webhookSecret,
        livemode,
        async reconcile(subscription, invoice) {
          return createStripeBillingReconciler(stripe, await scope())(subscription, invoice);
        },
      });
    },
  };
}
