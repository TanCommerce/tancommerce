/**
 * Injected mail adapter seam.
 * Core never hard-depends on a specific ESP (EmDash had `email:send`).
 */

export type MailMessage = {
  to: string | Array<string>;
  subject: string;
  text: string;
  html?: string;
  from?: string;
  replyTo?: string;
  /** Stable provider key for adapters that support duplicate-safe delivery. */
  idempotencyKey?: string;
};

export type MailAdapter = {
  send: (message: MailMessage) => Promise<{ id?: string }>;
};

export type MailAdapterFactory = () => MailAdapter | Promise<MailAdapter>;

/** No-op adapter for tests and local scaffolds. */
export const noopMailAdapter: MailAdapter = {
  send: async () => ({}),
};

let configured: MailAdapter | null = null;
const identityAdapters = new WeakSet<MailAdapter>();

export function storeMailIdentityEnabled(): boolean {
  return configured !== null && identityAdapters.has(configured);
}

export function setMailAdapter(adapter: MailAdapter | null): void {
  configured = adapter;
}

export function getMailAdapter(): MailAdapter {
  return configured ?? noopMailAdapter;
}

export async function sendMail(message: MailMessage): Promise<{ id?: string }> {
  return getMailAdapter().send(message);
}

/** Apply staff-managed identity to a host-owned mail adapter. */
export function withStoreMailIdentity(adapter: MailAdapter): MailAdapter {
  if (adapter === noopMailAdapter) {
    return adapter;
  }
  const wrapped: MailAdapter = {
    async send(message) {
      const { loadMailIdentity } = await import("./mail-identity.ts");
      const { identity } = await loadMailIdentity();
      const from =
        identity.from && identity.name
          ? `"${identity.name.replaceAll("\\", String.raw`\\`).replaceAll('"', String.raw`\"`)}" <${identity.from}>`
          : identity.from;
      return adapter.send({
        ...message,
        ...(message.from || !from ? null : { from }),
        ...(message.replyTo || !identity.replyTo ? null : { replyTo: identity.replyTo }),
      });
    },
  };
  identityAdapters.add(wrapped);
  return wrapped;
}
