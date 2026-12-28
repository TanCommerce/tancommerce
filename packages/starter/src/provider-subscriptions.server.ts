import { requirePermission } from "@tanstack/cms-core/server";
import { z } from "zod";
import { siteOrigin } from "./checkout-host.ts";

type PaystackBinding = { subscriptionCode: string; customerCode: string; planCode: string };
type FlutterwaveBinding = {
  subscriptionId: number;
  customerId: number;
  email: string;
  planId: number;
};

type StaffBindingPage<Binding> = {
  items: Array<{ reference: string; binding: Binding }>;
  nextCursor: string | null;
};

type SubscriptionProvider<Binding> = {
  /** Resolve this shopper's previously verified subscription binding on the server. */
  resolveBinding: (owner: string) => Promise<Binding | null>;
  /** Page through verified bindings belonging to the configured store. Use local UUIDs for references and cursors. */
  listStaffBindings?: (input: {
    cursor?: string;
    limit: number;
  }) => Promise<StaffBindingPage<Binding>>;
  client: { read: (binding: Binding) => Promise<{ status: string }> };
};

type StaffLifecycle<Binding> = {
  /** Resolve a local UUID against verified bindings in this store. */
  resolveBinding: (reference: string) => Promise<Binding | null>;
  /** Persist an attributable intent idempotently before any provider write. */
  recordIntent: (intent: {
    reference: string;
    requestId: string;
    actor: string;
    action: "activate" | "cancel";
  }) => Promise<void>;
};

export type StorefrontProviderSubscriptions = {
  signInUrl?: (returnTo: string) => string;
  paystack?: SubscriptionProvider<PaystackBinding> & {
    /** Enumerate verified subscription bindings belonging to this store's Paystack integration. */
    listReportBindings?: () => AsyncIterable<PaystackBinding>;
    client: {
      managementUrl: (binding: PaystackBinding) => Promise<string>;
      disable?: (binding: PaystackBinding) => Promise<{ status: string }>;
    };
    staffLifecycle?: StaffLifecycle<PaystackBinding>;
  };
  flutterwave?: SubscriptionProvider<FlutterwaveBinding> & {
    client: {
      cancel: (binding: FlutterwaveBinding) => Promise<{ status: string }>;
      activate?: (binding: FlutterwaveBinding) => Promise<{ status: string }>;
    };
    staffLifecycle?: StaffLifecycle<FlutterwaveBinding>;
  };
};

let configuration: StorefrontProviderSubscriptions | undefined;

export function configureProviderSubscriptions(options?: StorefrontProviderSubscriptions) {
  configuration = options;
}

export function providerSubscriptionSignInUrl(returnTo: string) {
  return configuration?.signInUrl?.(returnTo);
}

async function currentStatus<Binding>(owner: string, provider?: SubscriptionProvider<Binding>) {
  if (!provider) {
    return null;
  }
  try {
    const binding = await provider.resolveBinding(owner);
    if (!binding) {
      return null;
    }
    return { status: (await provider.client.read(binding)).status };
  } catch {
    return { status: null };
  }
}

export async function readProviderSubscriptions(owner: string) {
  const [paystack, flutterwave] = await Promise.all([
    currentStatus(owner, configuration?.paystack),
    currentStatus(owner, configuration?.flutterwave),
  ]);
  return { paystack, flutterwave };
}

/** Staff report source. The caller must authorize staff before invoking it. */
export async function readPaystackSubscriptionAttention() {
  const provider = configuration?.paystack;
  if (!provider?.listReportBindings) {
    return undefined;
  }
  try {
    const checked = new Set<string>();
    let count = 0;
    for await (const binding of provider.listReportBindings()) {
      if (checked.has(binding.subscriptionCode)) {
        continue;
      }
      const result = await provider.client.read(binding);
      checked.add(binding.subscriptionCode);
      if (result.status === "attention") {
        count++;
      }
    }
    return { count };
  } catch {
    return null;
  }
}

const staffPageLimit = 25;
const uuid = z.uuid();
const knownStatuses = new Set(["active", "attention", "complete", "non-renewing", "cancelled"]);

async function readStaffBindingPage<Binding>(
  provider: SubscriptionProvider<Binding> | undefined,
  cursor?: string,
) {
  if (!provider?.listStaffBindings) {
    return { kind: "unconfigured" as const };
  }
  try {
    const page = await provider.listStaffBindings({ cursor, limit: staffPageLimit });
    const nextCursor = uuid.nullable().parse(page.nextCursor);
    const references = page.items.map(({ reference }) => uuid.parse(reference));
    if (
      references.length > staffPageLimit ||
      new Set(references).size !== references.length ||
      (nextCursor !== null && (nextCursor === cursor || references.length === 0))
    ) {
      return { kind: "unavailable" as const };
    }
    const items = await Promise.all(
      page.items.map(async ({ reference, binding }) => {
        try {
          const { status } = await provider.client.read(binding);
          return { reference, status: knownStatuses.has(status) ? status : "unknown" };
        } catch {
          return { reference, status: "unavailable" };
        }
      }),
    );
    return { kind: "list" as const, items, nextCursor };
  } catch {
    return { kind: "unavailable" as const };
  }
}

async function staffProviderSession(
  request: Request,
  permission: "content.read" | "content.publish",
) {
  try {
    const session = await requirePermission(permission, request);
    if (
      !session.user ||
      (!session.isAdmin && session.role !== "editor") ||
      session.agent ||
      session.scope?.apiKeyId ||
      session.scope?.collections
    ) {
      return null;
    }
    return session;
  } catch {
    return null;
  }
}

export async function readStaffProviderSubscriptions(
  request: Request,
  input: { provider: "paystack" | "flutterwave"; cursor?: string },
) {
  if (!(await staffProviderSession(request, "content.read"))) {
    return { kind: "forbidden" as const };
  }
  const cursor = uuid.optional().safeParse(input.cursor);
  if (!cursor.success) {
    return { kind: "unavailable" as const };
  }
  if (input.provider === "paystack") {
    const paystack = configuration?.paystack;
    const page = await readStaffBindingPage(paystack, cursor.data);
    return page.kind === "list"
      ? {
          ...page,
          canCancel: Boolean(paystack?.staffLifecycle && paystack.client.disable),
          canActivate: false,
        }
      : page;
  }
  const flutterwave = configuration?.flutterwave;
  const page = await readStaffBindingPage(flutterwave, cursor.data);
  if (page.kind !== "list") {
    return page;
  }
  return {
    ...page,
    canCancel: Boolean(flutterwave?.staffLifecycle),
    canActivate: Boolean(flutterwave?.staffLifecycle && flutterwave.client.activate),
  };
}

export const staffSubscriptionAction = z.object({
  provider: z.enum(["paystack", "flutterwave"]),
  reference: uuid,
  requestId: uuid,
  action: z.enum(["activate", "cancel"]),
});

type StaffAction = z.infer<typeof staffSubscriptionAction>;

async function changeBoundSubscription<Binding>(
  input: StaffAction,
  actor: string,
  provider: SubscriptionProvider<Binding> | undefined,
  lifecycle: StaffLifecycle<Binding> | undefined,
  change: ((binding: Binding) => Promise<{ status: string }>) | undefined,
) {
  if (!provider || !lifecycle || !change) {
    return "unavailable";
  }
  const { reference, requestId, action } = input;
  const binding = await lifecycle.resolveBinding(reference);
  if (!binding) {
    return "unavailable";
  }
  await lifecycle.recordIntent({ reference, requestId, actor, action });
  await change(binding);
  const { status } = await provider.client.read(binding);
  return (
    action === "activate"
      ? status === "active"
      : status === "cancelled" || (input.provider === "paystack" && status === "non-renewing")
  )
    ? "updated"
    : "unavailable";
}

export async function updateStaffProviderSubscription(request: Request, input: StaffAction) {
  const origin = siteOrigin();
  if (request.method !== "POST" || !origin || request.headers.get("origin") !== origin) {
    return "forbidden";
  }
  const session = await staffProviderSession(request, "content.publish");
  if (!session?.user) {
    return "forbidden";
  }
  const parsed = staffSubscriptionAction.safeParse(input);
  if (!parsed.success) {
    return "unavailable";
  }
  try {
    const active = parsed.data.action === "activate";
    if (parsed.data.provider === "paystack") {
      const provider = configuration?.paystack;
      return await changeBoundSubscription(
        parsed.data,
        session.user.id,
        provider,
        provider?.staffLifecycle,
        active ? undefined : provider?.client.disable?.bind(provider.client),
      );
    }
    const provider = configuration?.flutterwave;
    return await changeBoundSubscription(
      parsed.data,
      session.user.id,
      provider,
      provider?.staffLifecycle,
      active
        ? provider?.client.activate?.bind(provider.client)
        : provider?.client.cancel.bind(provider.client),
    );
  } catch {
    return "unavailable";
  }
}

export async function manageProviderSubscription(
  owner: string,
  intent: "paystack-manage" | "flutterwave-cancel",
  returnUrl: string,
) {
  if (intent === "paystack-manage") {
    const provider = configuration?.paystack;
    const binding = await provider?.resolveBinding(owner);
    if (!provider || !binding) {
      return null;
    }
    const url = URL.parse(await provider.client.managementUrl(binding));
    if (
      url?.origin !== "https://paystack.com" ||
      !url.pathname.startsWith("/manage/subscriptions/") ||
      !url.searchParams.get("subscription_token")
    ) {
      throw new Error("Invalid Paystack management redirect.");
    }
    return url.href;
  }

  const provider = configuration?.flutterwave;
  const binding = await provider?.resolveBinding(owner);
  if (!provider || !binding) {
    return null;
  }
  if ((await provider.client.cancel(binding)).status !== "cancelled") {
    throw new Error("Flutterwave subscription cancellation is unconfirmed.");
  }
  return returnUrl;
}
