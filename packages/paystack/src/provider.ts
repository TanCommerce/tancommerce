import type {
  HostedCheckoutInput,
  HostedCheckoutResult,
  PaymentProviderScope,
} from "tancommerce/payment-provider";
import {
  isPaystackObject as isObject,
  paystackId as paymentId,
  readPaystackResponse as readResponse,
} from "./response.ts";
import type { PaystackData as ProviderData } from "./response.ts";

type Money = HostedCheckoutInput["amount"];
const referencePattern = /^[a-zA-Z0-9.=-]{1,100}$/;
const currencies = new Set(["GHS", "KES", "NGN", "ZAR", "USD"]);
const splitCurrencies = new Set(["GHS", "NGN", "ZAR", "USD"]);

function validAmount(amount: Money): boolean {
  return (
    Number.isSafeInteger(amount?.amount) && amount.amount > 0 && currencies.has(amount.currency)
  );
}

function readActiveFlag(value: unknown): boolean | undefined {
  if (value === true || value === 1) {
    return true;
  }
  if (value === false || value === 0) {
    return false;
  }
  return undefined;
}

export type PaystackHostedClientOptions = {
  /** Account identity and its matching credentials are trusted host configuration. */
  scope: PaymentProviderScope;
  apiKey: string;
  allowedCallbackOrigins: ReadonlyArray<string>;
  fetch?: typeof globalThis.fetch;
};

/** Must be derived from a validated frozen allocation and provider-authenticated seller bindings. */
export type PaystackMarketplacePlan = {
  allocation: {
    currency: string;
    payableAmount: number;
    platformAmount: number;
    routing: string;
    feeBearer: string;
    sellers: ReadonlyArray<{ sellerId: string; amount: number }>;
  };
  destinations: ReadonlyArray<{ sellerId: string; subaccount: string }>;
  /** Account-specific verified limit supplied by the host. */
  maxSubaccounts: number;
};

function isList(value: unknown): boolean {
  return Array.isArray(value);
}

function marketplaceSplit(input: HostedCheckoutInput, plan: PaystackMarketplacePlan) {
  const { allocation, destinations, maxSubaccounts } = plan;
  if (
    !allocation ||
    !isList(allocation.sellers) ||
    !isList(destinations) ||
    allocation.routing !== "payment" ||
    allocation.feeBearer !== "platform" ||
    allocation.currency !== input.amount.currency ||
    !splitCurrencies.has(allocation.currency) ||
    allocation.payableAmount !== input.amount.amount ||
    !Number.isSafeInteger(allocation.platformAmount) ||
    allocation.platformAmount < 0 ||
    !Number.isSafeInteger(maxSubaccounts) ||
    maxSubaccounts < 1 ||
    maxSubaccounts > 100 ||
    allocation.sellers.length < 2 ||
    allocation.sellers.length > 100 ||
    destinations.length !== allocation.sellers.length
  ) {
    throw new Error("Unsupported Paystack marketplace allocation");
  }
  const destinationsBySeller = new Map<string, string>();
  const accounts = new Set<string>();
  for (const destination of destinations) {
    if (
      typeof destination.sellerId !== "string" ||
      !destination.sellerId ||
      destination.sellerId !== destination.sellerId.trim() ||
      destination.sellerId.length > 256 ||
      !/^ACCT_[a-zA-Z0-9]+$/.test(destination.subaccount) ||
      destinationsBySeller.has(destination.sellerId) ||
      accounts.has(destination.subaccount)
    ) {
      throw new Error("Invalid Paystack destination");
    }
    destinationsBySeller.set(destination.sellerId, destination.subaccount);
    accounts.add(destination.subaccount);
  }
  let total = BigInt(allocation.platformAmount);
  const seen = new Set<string>();
  const subaccounts: Array<{ subaccount: string; share: number }> = [];
  for (const seller of allocation.sellers) {
    const account = destinationsBySeller.get(seller.sellerId);
    if (
      !account ||
      seen.has(seller.sellerId) ||
      !Number.isSafeInteger(seller.amount) ||
      seller.amount < 0
    ) {
      throw new Error("Invalid Paystack seller share");
    }
    seen.add(seller.sellerId);
    total += BigInt(seller.amount);
    if (seller.amount > 0) {
      subaccounts.push({ subaccount: account, share: seller.amount });
    }
  }
  if (
    total !== BigInt(input.amount.amount) ||
    subaccounts.length === 0 ||
    subaccounts.length > maxSubaccounts
  ) {
    throw new Error("Unsupported Paystack marketplace allocation");
  }
  return {
    name: input.idempotencyKey,
    type: "flat",
    currency: allocation.currency,
    bearer_type: "account",
    subaccounts,
  };
}

type InitializePayload = {
  email: string;
  amount: string;
  currency: string;
  reference: string;
  callback_url: string;
  split?: ReturnType<typeof marketplaceSplit>;
};

/** Low-level adapter: durable initiation and verified settlement are the caller's responsibility. */
export function createPaystackHostedClient(options: PaystackHostedClientOptions) {
  const scope = { ...options.scope };
  const prefixes =
    scope.environment === "test" ? ["sk_test_", "rk_test_"] : ["sk_live_", "rk_live_"];
  if (
    !scope.marketplace.trim() ||
    !scope.account.trim() ||
    !["test", "live"].includes(scope.environment) ||
    !prefixes.some(
      (prefix) => options.apiKey.startsWith(prefix) && options.apiKey.length > prefix.length,
    )
  ) {
    throw new Error("Invalid Paystack account configuration");
  }
  const apiKey = options.apiKey;
  const allowedOrigins = new Set(
    options.allowedCallbackOrigins.map((value) => {
      const url = URL.parse(value);
      if (
        !url ||
        url.protocol !== "https:" ||
        url.origin !== value ||
        url.username ||
        url.password
      ) {
        throw new Error("Invalid Paystack callback origin");
      }
      return value;
    }),
  );
  const fetcher = options.fetch ?? globalThis.fetch;
  async function request(path: string, init: RequestInit): Promise<ProviderData> {
    try {
      const response = await fetcher(`https://api.paystack.co${path}`, {
        ...init,
        headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
      });
      return await readResponse(response);
    } catch {
      throw new Error("Paystack request could not be confirmed");
    }
  }
  function prepare(
    input: HostedCheckoutInput,
    split?: ReturnType<typeof marketplaceSplit>,
  ): InitializePayload {
    const reference = input.idempotencyKey;
    const callback = URL.parse(input.successUrl);
    if (
      !reference ||
      !referencePattern.test(reference) ||
      !validAmount(input.amount) ||
      !input.customerEmail ||
      !callback ||
      callback.protocol !== "https:" ||
      callback.username ||
      callback.password ||
      !allowedOrigins.has(callback.origin) ||
      (split
        ? input.requirements?.marketplace &&
          (input.requirements.marketplace.timing !== "payment" ||
            input.requirements.marketplace.feeBearer !== "platform")
        : Boolean(input.requirements?.marketplace)) ||
      (input.requirements &&
        (input.requirements.style !== "hosted" ||
          input.requirements.currency !== input.amount.currency)) ||
      input.requirements?.features.length ||
      input.requirements?.paymentMethods.length ||
      input.expiresAt ||
      input.metadata
    ) {
      throw new Error("Unsupported Paystack checkout input");
    }
    const payload: InitializePayload = {
      email: input.customerEmail,
      amount: String(input.amount.amount),
      currency: input.amount.currency,
      reference,
      callback_url: callback.href,
    };
    if (split) {
      payload.split = split;
    }
    return payload;
  }
  async function initialize(payload: InitializePayload): Promise<HostedCheckoutResult> {
    const reference = payload.reference;
    const result = await request("/transaction/initialize", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    if (
      !isObject(result) ||
      result.status !== true ||
      !isObject(result.data) ||
      result.data.reference !== reference ||
      typeof result.data.authorization_url !== "string" ||
      typeof result.data.access_code !== "string" ||
      !result.data.access_code
    ) {
      throw new Error("Invalid Paystack initialization response");
    }
    const redirect = URL.parse(result.data.authorization_url);
    if (
      !redirect ||
      redirect.protocol !== "https:" ||
      redirect.hostname !== "checkout.paystack.com" ||
      redirect.port ||
      redirect.username ||
      redirect.password
    ) {
      throw new Error("Invalid Paystack checkout URL");
    }
    return { provider: "paystack", url: redirect.href, sessionId: result.data.access_code };
  }
  /** A provider observation only; this does not prove seller ownership or split eligibility. */
  async function inspectSubaccount(value: {
    subaccount: string;
    currency: string;
  }): Promise<
    { status: "unavailable" } | { status: "active" | "inactive" | "unverified"; checkedAt: number }
  > {
    const { subaccount, currency } = value;
    const integration = Number(scope.account);
    if (
      !/^[1-9][0-9]*$/.test(scope.account) ||
      !Number.isSafeInteger(integration) ||
      String(integration) !== scope.account ||
      !/^ACCT_[a-zA-Z0-9]+$/.test(subaccount) ||
      !currencies.has(currency)
    ) {
      return { status: "unavailable" };
    }
    try {
      const response = await request(`/subaccount/${encodeURIComponent(subaccount)}`, {
        method: "GET",
      });
      if (response.status !== true || !isObject(response.data)) {
        return { status: "unavailable" };
      }
      const data = response.data;
      const active = readActiveFlag(data.active);
      if (
        data.integration !== integration ||
        data.managed_by_integration !== integration ||
        data.domain !== scope.environment ||
        data.subaccount_code !== subaccount ||
        data.currency !== currency ||
        active === undefined ||
        typeof data.is_verified !== "boolean"
      ) {
        return { status: "unavailable" };
      }
      return {
        status: !active ? "inactive" : data.is_verified ? "active" : "unverified",
        checkedAt: Date.now(),
      };
    } catch {
      return { status: "unavailable" };
    }
  }
  return {
    /** Read-only authentication probe. It proves key access only, not seller ownership or split eligibility. */
    async checkConnection(): Promise<{ status: "authenticated" }> {
      let result: ProviderData;
      try {
        result = await request("/integration/payment_session_timeout", { method: "GET" });
      } catch {
        throw new Error("Paystack connection could not be verified");
      }
      const timeout = isObject(result.data) ? result.data.payment_session_timeout : undefined;
      if (
        result.status !== true ||
        typeof timeout !== "number" ||
        !Number.isSafeInteger(timeout) ||
        timeout < 0
      ) {
        throw new Error("Paystack connection could not be verified");
      }
      return { status: "authenticated" };
    },
    async initialize(input: HostedCheckoutInput) {
      return await initialize(prepare(input));
    },
    /** Caller must persist the intent and independently verify every seller binding and account capability. */
    async initializeMarketplace(input: HostedCheckoutInput, plan: PaystackMarketplacePlan) {
      if (
        !validAmount(input.amount) ||
        !input.idempotencyKey ||
        !referencePattern.test(input.idempotencyKey)
      ) {
        throw new Error("Unsupported Paystack checkout input");
      }
      const split = marketplaceSplit(input, plan);
      const payload = prepare(input, split);
      for (const destination of split.subaccounts) {
        const result = await inspectSubaccount({
          subaccount: destination.subaccount,
          currency: payload.currency,
        });
        if (result.status !== "active") {
          throw new Error("Paystack subaccount is unavailable");
        }
      }
      return await initialize(payload);
    },
    inspectSubaccount,
    async verify(expected: {
      reference: string;
      amount: Money;
    }): Promise<
      | { status: "unresolved" }
      | { status: "verified_paid"; reference: string; paymentId: string; amount: Money }
    > {
      const reference = expected.reference;
      const amount = { ...expected.amount };
      if (!referencePattern.test(reference) || !validAmount(amount)) {
        return { status: "unresolved" };
      }
      let result: unknown;
      try {
        result = await request(`/transaction/verify/${encodeURIComponent(reference)}`, {
          method: "GET",
        });
      } catch {
        return { status: "unresolved" };
      }
      if (!isObject(result) || result.status !== true || !isObject(result.data)) {
        return { status: "unresolved" };
      }
      const data = result.data;
      const transactionId = paymentId(data.id);
      if (
        !transactionId ||
        data.status !== "success" ||
        data.reference !== reference ||
        data.amount !== amount.amount ||
        data.currency !== amount.currency ||
        data.domain !== scope.environment
      ) {
        return { status: "unresolved" };
      }
      return {
        status: "verified_paid",
        reference,
        paymentId: transactionId,
        amount,
      };
    },
  };
}
