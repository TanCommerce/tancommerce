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

export type StorefrontProviderSubscriptions = {
  signInUrl?: (returnTo: string) => string;
  paystack?: SubscriptionProvider<PaystackBinding> & {
    client: { managementUrl: (binding: PaystackBinding) => Promise<string> };
  };
  flutterwave?: SubscriptionProvider<FlutterwaveBinding> & {
    client: {
      cancel: (binding: FlutterwaveBinding) => Promise<{ status: string }>;
      activate?: (binding: FlutterwaveBinding) => Promise<{ status: string }>;
    };
    staffLifecycle?: {
      /** Resolve a local UUID against verified bindings in this store. */
      resolveBinding: (reference: string) => Promise<FlutterwaveBinding | null>;
      /** Persist an attributable intent idempotently before any provider write. */
      recordIntent: (intent: {
        reference: string;
        requestId: string;
        actor: string;
        action: "activate" | "cancel";
      }) => Promise<void>;
    };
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
    const page = await readStaffBindingPage(configuration?.paystack, cursor.data);
    return page.kind === "list" ? { ...page, canCancel: false, canActivate: false } : page;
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

export const flutterwaveStaffAction = z.object({
  reference: uuid,
  requestId: uuid,
  action: z.enum(["activate", "cancel"]),
});

export async function updateStaffFlutterwaveSubscription(
  request: Request,
  input: z.infer<typeof flutterwaveStaffAction>,
) {
  const origin = siteOrigin();
  if (request.method !== "POST" || !origin || request.headers.get("origin") !== origin) {
    return "forbidden";
  }
  const session = await staffProviderSession(request, "content.publish");
  if (!session?.user) {
    return "forbidden";
  }
  const parsed = flutterwaveStaffAction.safeParse(input);
  const provider = configuration?.flutterwave;
  if (!parsed.success || !provider?.staffLifecycle) {
    return "unavailable";
  }
  const { reference, requestId, action } = parsed.data;
  try {
    const binding = await provider.staffLifecycle.resolveBinding(reference);
    if (!binding || (action === "activate" && !provider.client.activate)) {
      return "unavailable";
    }
    await provider.staffLifecycle.recordIntent({
      reference,
      requestId,
      actor: session.user.id,
      action,
    });
    if (action === "activate") {
      await provider.client.activate?.(binding);
    } else {
      await provider.client.cancel(binding);
    }
    const current = await provider.client.read(binding);
    return current.status === (action === "activate" ? "active" : "cancelled")
      ? "updated"
      : "unavailable";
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
