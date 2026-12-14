import type {
  HostedCheckoutInput,
  HostedCheckoutResult,
  PaymentProviderScope,
} from "tancommerce/payment-provider";
import { createFlutterwaveTokenSource } from "./oauth.ts";
import type { FlutterwaveTokenSourceOptions } from "./oauth.ts";
import { exactMinor, supportsRawNumberSource } from "./refunds.ts";

export type FlutterwaveOrderPreparation = {
  customer: {
    address: {
      city: string;
      country: string;
      line1: string;
      line2?: string;
      postal_code: string;
      state: string;
    };
    name: { first: string; middle?: string; last: string };
    phone: { country_code: string; number: string };
  };
  paymentMethod: {
    type: string;
    customer_id?: string;
    meta?: Record<string, string | number | boolean>;
  };
};

export type FlutterwaveOrderClientOptions = FlutterwaveTokenSourceOptions & {
  assertAccount: (scope: Readonly<PaymentProviderScope>) => boolean | Promise<boolean>;
  prepareOrder: (input: {
    email: string;
    amount: HostedCheckoutInput["amount"];
    reference: string;
    paymentMethods: ReadonlyArray<string>;
  }) => FlutterwaveOrderPreparation | Promise<FlutterwaveOrderPreparation>;
  verifiedCurrencies: ReadonlyArray<string>;
  verifiedPaymentMethods: ReadonlyArray<string>;
};

type OrderInput = HostedCheckoutInput & { reference: string };
type OrderObservation = HostedCheckoutResult & { provider: "flutterwave"; sessionId: string };
type OrderResponse = {
  id: string;
  amount: { source: string };
  currency: string;
  reference: string;
  status: string;
  actionType: string;
  redirectUrl?: string;
};
type OrderEnvelope = { status?: unknown; data?: unknown };
type OrderData = {
  id?: unknown;
  amount?: unknown;
  currency?: unknown;
  reference?: unknown;
  status?: unknown;
  next_action?: unknown;
};
type DecimalAmount = { source?: unknown };
type NextAction = { type?: unknown; redirect_url?: unknown };
type RedirectAction = { url?: unknown };

const supportedCurrencies = new Set(["NGN", "GHS", "KES", "ZAR", "USD", "EUR", "GBP"]);
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function decimal(amount: number) {
  return `${Math.floor(amount / 100)}.${String(amount % 100).padStart(2, "0")}`;
}
function safeHttpsUrl(value: string) {
  const url = URL.parse(value);
  return Boolean(url && url.protocol === "https:" && !url.username && !url.password);
}
function providerUrl(value: string) {
  const url = URL.parse(value);
  return Boolean(
    url &&
    url.protocol === "https:" &&
    !url.username &&
    !url.password &&
    !url.port &&
    ["flutterwave.com", "flutterwave.cloud"].some(
      (domain) => url.hostname === domain || url.hostname.endsWith(`.${domain}`),
    ),
  );
}
function object(value: unknown): value is object {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function orderEnvelope(value: unknown): value is OrderEnvelope {
  return object(value) && "status" in value && "data" in value;
}
function orderData(value: unknown): value is OrderData {
  return (
    value !== null &&
    typeof value === "object" &&
    "id" in value &&
    "amount" in value &&
    "currency" in value &&
    "reference" in value &&
    "status" in value &&
    "next_action" in value
  );
}
function decimalAmount(value: unknown): value is DecimalAmount {
  return object(value) && "source" in value;
}
function nextAction(value: unknown): value is NextAction {
  return object(value) && "type" in value;
}
function redirectAction(value: unknown): value is RedirectAction {
  return object(value) && "url" in value;
}
function boundedText(value: unknown, min: number, max: number) {
  return typeof value === "string" && value.length >= min && value.length <= max;
}
function validMetadata(value: HostedCheckoutInput["metadata"]): boolean {
  return (
    value === undefined ||
    (Object.keys(value).length <= 32 &&
      Object.entries(value).every(
        ([key, item]) => boundedText(key, 1, 128) && typeof item === "string" && item.length <= 256,
      ))
  );
}
function validPreparation(value: FlutterwaveOrderPreparation): boolean {
  return (
    value !== null &&
    typeof value === "object" &&
    object(value.customer) &&
    object(value.customer.address) &&
    boundedText(value.customer.address.city, 1, 256) &&
    /^[A-Z]{2}$/.test(value.customer.address.country) &&
    boundedText(value.customer.address.line1, 1, 256) &&
    (value.customer.address.line2 === undefined ||
      boundedText(value.customer.address.line2, 1, 256)) &&
    boundedText(value.customer.address.postal_code, 1, 64) &&
    boundedText(value.customer.address.state, 1, 256) &&
    object(value.customer.name) &&
    boundedText(value.customer.name.first, 2, 50) &&
    (value.customer.name.middle === undefined || boundedText(value.customer.name.middle, 2, 50)) &&
    boundedText(value.customer.name.last, 2, 50) &&
    object(value.customer.phone) &&
    /^[0-9]{1,3}$/.test(value.customer.phone.country_code) &&
    /^[0-9]{7,10}$/.test(value.customer.phone.number) &&
    object(value.paymentMethod) &&
    /^[a-z][a-z0-9_-]{0,63}$/.test(value.paymentMethod.type) &&
    (value.paymentMethod.customer_id === undefined ||
      boundedText(value.paymentMethod.customer_id, 1, 128)) &&
    (value.paymentMethod.meta === undefined ||
      (object(value.paymentMethod.meta) &&
        Object.entries(value.paymentMethod.meta).every(
          ([key, item]) =>
            boundedText(key, 1, 128) &&
            (typeof item === "string"
              ? item.length <= 256
              : typeof item === "number"
                ? Number.isFinite(item)
                : typeof item === "boolean"),
        )))
  );
}

function readOrderResponse(value: unknown): OrderResponse | null {
  if (!orderEnvelope(value) || value.status !== "success" || !orderData(value.data)) {
    return null;
  }
  const { id, amount, currency, reference, status, next_action: action } = value.data;
  const amountSource = decimalAmount(amount) ? amount.source : null;
  const actionType = nextAction(action) ? action.type : null;
  if (
    typeof id !== "string" ||
    !/^[a-zA-Z0-9_-]{1,128}$/.test(id) ||
    typeof amountSource !== "string" ||
    typeof currency !== "string" ||
    !/^[A-Z]{3}$/.test(currency) ||
    typeof reference !== "string" ||
    !/^[a-zA-Z0-9-]{12,42}$/.test(reference) ||
    typeof status !== "string" ||
    typeof actionType !== "string"
  ) {
    return null;
  }
  const redirect = nextAction(action) ? action.redirect_url : undefined;
  const redirectUrl = redirectAction(redirect) ? redirect.url : undefined;
  return {
    id,
    amount: { source: amountSource },
    currency,
    reference,
    status,
    actionType,
    ...(typeof redirectUrl === "string" && { redirectUrl }),
  };
}

async function parseOrderResponse(response: Response): Promise<OrderResponse | null> {
  if (!response.ok || !response.body) {
    return null;
  }
  const reader: ReadableStreamDefaultReader<Uint8Array> = response.body.getReader();
  const chunks: Array<Uint8Array> = [];
  let length = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) {
        break;
      }
      length += part.value.byteLength;
      if (length > 1_048_576) {
        void reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
  try {
    const body = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
    const payload: unknown = JSON.parse(
      body,
      (key: string, value: unknown, context?: { source?: string }) =>
        key === "amount" && typeof value === "number" ? { source: context?.source } : value,
    );
    return readOrderResponse(payload);
  } catch {
    return null;
  }
}

/** V4 direct-order client; non-redirect authorization actions remain unresolved. */
export function createFlutterwaveOrderClient(options: FlutterwaveOrderClientOptions) {
  const scope = Object.freeze({ ...options.scope });
  const currencies = [...options.verifiedCurrencies];
  const paymentMethods = [...options.verifiedPaymentMethods];
  if (
    !scope.marketplace ||
    !scope.account ||
    !["test", "live"].includes(scope.environment) ||
    currencies.length === 0 ||
    new Set(currencies).size !== currencies.length ||
    currencies.some((currency) => !supportedCurrencies.has(currency)) ||
    paymentMethods.length === 0 ||
    new Set(paymentMethods).size !== paymentMethods.length ||
    paymentMethods.some((method) => !/^[a-z][a-z0-9_-]{0,63}$/.test(method)) ||
    typeof options.assertAccount !== "function" ||
    typeof options.prepareOrder !== "function" ||
    !supportsRawNumberSource()
  ) {
    throw new Error("Flutterwave v4 order client is not configured");
  }
  const assertAccount = options.assertAccount;
  const prepareOrder = options.prepareOrder;
  const tokenSource = createFlutterwaveTokenSource({ ...options, scope });
  const fetcher = options.fetch ?? globalThis.fetch;
  const base =
    scope.environment === "test"
      ? "https://developersandbox-api.flutterwave.com"
      : "https://f4bexperience.flutterwave.com";

  return Object.freeze({
    /** Read-only OAuth and host account-binding probe; does not mutate provider state. */
    async checkConnection(): Promise<{ status: "authenticated" }> {
      try {
        if ((await assertAccount(scope)) !== true) {
          throw new Error("account unavailable");
        }
        return await tokenSource.checkConnection();
      } catch {
        throw new Error("Flutterwave connection could not be verified");
      }
    },
    async initialize(
      value: OrderInput,
    ): Promise<OrderObservation | { status: "unknown" | "not_started" }> {
      const input = structuredClone(value);
      if (
        !/^[a-zA-Z0-9-]{12,42}$/.test(input.reference) ||
        input.idempotencyKey !== input.reference ||
        !currencies.includes(input.amount.currency) ||
        !Number.isSafeInteger(input.amount.amount) ||
        input.amount.amount < 1 ||
        input.amount.amount > 99_999_999 ||
        !emailPattern.test(input.customerEmail) ||
        input.customerEmail.length > 254 ||
        !safeHttpsUrl(input.successUrl) ||
        input.requirements?.style !== "hosted" ||
        input.requirements.currency !== input.amount.currency ||
        input.requirements.marketplace !== undefined ||
        input.requirements.paymentMethods.length === 0 ||
        input.requirements.paymentMethods.some((method) => !paymentMethods.includes(method)) ||
        input.requirements.features.length !== 0 ||
        !validMetadata(input.metadata) ||
        !supportsRawNumberSource()
      ) {
        return { status: "not_started" };
      }
      try {
        if ((await assertAccount(scope)) !== true) {
          return { status: "not_started" };
        }
        const prepared = await prepareOrder({
          email: input.customerEmail,
          amount: { ...input.amount },
          reference: input.reference,
          paymentMethods: input.requirements.paymentMethods,
        });
        if (
          !validPreparation(prepared) ||
          !input.requirements.paymentMethods.includes(prepared.paymentMethod.type)
        ) {
          return { status: "not_started" };
        }
        const body = JSON.stringify({
          amount: Number(decimal(input.amount.amount)),
          currency: input.amount.currency,
          reference: input.reference,
          customer: { ...prepared.customer, email: input.customerEmail },
          payment_method: prepared.paymentMethod,
          redirect_url: input.successUrl,
          ...(input.metadata && { meta: input.metadata }),
        });
        const token = await tokenSource.getToken();
        const response = await fetcher(`${base}/orchestration/direct-orders`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
            "x-idempotency-key": input.reference,
            "x-trace-id": `tcflw-${input.reference}`,
          },
          body,
          redirect: "error",
          signal: AbortSignal.timeout(15_000),
        });
        const order = await parseOrderResponse(response);
        if (
          !order ||
          order.reference !== input.reference ||
          !["pending", "authorized"].includes(order.status) ||
          order.currency !== input.amount.currency ||
          exactMinor(order.amount) !== input.amount.amount ||
          order.actionType !== "redirect_url" ||
          !order.redirectUrl ||
          !providerUrl(order.redirectUrl) ||
          (await assertAccount(scope)) !== true
        ) {
          return { status: "unknown" };
        }
        return { provider: "flutterwave", sessionId: order.id, url: order.redirectUrl };
      } catch {
        return { status: "unknown" };
      }
    },
  });
}
