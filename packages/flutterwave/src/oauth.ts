import type { PaymentProviderScope } from "tancommerce/payment-provider";

export type FlutterwaveTokenSourceOptions = {
  /** Bind each source to one trusted account and environment; credentials remain server-only. */
  scope: PaymentProviderScope;
  clientId: string;
  clientSecret: string;
  fetch?: typeof globalThis.fetch;
};

const endpoint = "https://idp.flutterwave.com/realms/flutterwave/protocol/openid-connect/token";
type TokenResponse = { access_token?: unknown; token_type?: unknown; expires_in?: unknown };
function object(value: unknown): value is TokenResponse {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function credential(value: string) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 2048 &&
    /^[\u0021-\u007e]+$/.test(value)
  );
}
async function parseResponse(response: Response): Promise<TokenResponse> {
  if (!response.ok || !response.body) {
    throw new Error("response unavailable");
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
      if (length > 65_536) {
        void reader.cancel().catch(() => {});
        throw new Error("response too large");
      }
      chunks.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
  const data: unknown = JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)),
  );
  if (!object(data)) {
    throw new Error("invalid response");
  }
  return data;
}

/** Server-only OAuth token source. It does not establish account ownership or payment capabilities. */
export function createFlutterwaveTokenSource(options: FlutterwaveTokenSourceOptions) {
  const scope = { ...options.scope };
  const { clientId, clientSecret } = options;
  if (
    !credential(scope.marketplace) ||
    !credential(scope.account) ||
    !["test", "live"].includes(scope.environment) ||
    !credential(clientId) ||
    !credential(clientSecret)
  ) {
    throw new Error("Flutterwave authentication is not configured");
  }
  const fetcher = options.fetch ?? globalThis.fetch;
  let cached: { token: string; refreshAt: number } | undefined;
  let pending: Promise<string> | undefined;
  async function requestToken() {
    const started = Date.now();
    try {
      const form = new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: "client_credentials",
      });
      const response = await fetcher(endpoint, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: form.toString(),
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
      const data = await parseResponse(response);
      if (
        typeof data.access_token !== "string" ||
        !/^[\u0021-\u007e]{1,8192}$/.test(data.access_token) ||
        data.token_type !== "Bearer" ||
        typeof data.expires_in !== "number" ||
        !Number.isSafeInteger(data.expires_in) ||
        data.expires_in <= 60 ||
        data.expires_in > 86_400
      ) {
        throw new Error("invalid response");
      }
      const refreshAt = started + (data.expires_in - 60) * 1000;
      if (refreshAt <= Date.now()) {
        throw new Error("expired response");
      }
      cached = { token: data.access_token, refreshAt };
      return data.access_token;
    } catch {
      throw new Error("Flutterwave authentication unavailable");
    }
  }
  async function getToken() {
    if (cached && Date.now() < cached.refreshAt) {
      return cached.token;
    }
    if (!pending) {
      pending = requestToken();
    }
    const current = pending;
    try {
      return await current;
    } finally {
      if (pending === current) {
        pending = undefined;
      }
    }
  }
  return Object.freeze({
    /** Read-only credential probe. It proves OAuth access only, not account ownership or capabilities. */
    async checkConnection(): Promise<{ status: "authenticated" }> {
      await getToken();
      return { status: "authenticated" };
    },
    getToken,
  });
}
