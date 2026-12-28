type PaystackBinding = { subscriptionCode: string; customerCode: string; planCode: string };
type FlutterwaveBinding = {
  subscriptionId: number;
  customerId: number;
  email: string;
  planId: number;
};

type SubscriptionProvider<Binding> = {
  /** Resolve this shopper's previously verified subscription binding on the server. */
  resolveBinding: (owner: string) => Promise<Binding | null>;
  client: { read: (binding: Binding) => Promise<{ status: string }> };
};

export type StorefrontProviderSubscriptions = {
  signInUrl?: (returnTo: string) => string;
  paystack?: SubscriptionProvider<PaystackBinding> & {
    /** Enumerate verified subscription bindings belonging to this store's Paystack integration. */
    listReportBindings?: () => AsyncIterable<PaystackBinding>;
    client: { managementUrl: (binding: PaystackBinding) => Promise<string> };
  };
  flutterwave?: SubscriptionProvider<FlutterwaveBinding> & {
    client: { cancel: (binding: FlutterwaveBinding) => Promise<{ status: string }> };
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
