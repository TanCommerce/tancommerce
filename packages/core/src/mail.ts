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

export function setMailAdapter(adapter: MailAdapter | null): void {
  configured = adapter;
}

export function getMailAdapter(): MailAdapter {
  return configured ?? noopMailAdapter;
}

export async function sendMail(message: MailMessage): Promise<{ id?: string }> {
  return getMailAdapter().send(message);
}
