// Loaded only by the disposable generated-storefront test host.
import { appendFileSync, existsSync } from "node:fs";
import { runEventDispatch } from "@tanstack/cms-core/server";
import { setMailAdapter } from "tancommerce";

setMailAdapter({
  async send(message) {
    const failing = existsSync(process.env.TANCOMMERCE_SMOKE_MAIL_FAIL);
    appendFileSync(
      process.env.TANCOMMERCE_SMOKE_MAILBOX,
      `${JSON.stringify({ failing, to: message.to, text: failing ? null : message.text })}\n`,
    );
    if (failing) {
      throw new Error("Simulated mail delivery failure");
    }
    return {};
  },
});

if (process.env.TANCOMMERCE_SMOKE_MAILBOX) {
  const timer = setInterval(() => {
    void runEventDispatch({ now: new Date(Date.now() + 60_000).toISOString() }).catch(() => {});
  }, 250);
  timer.unref();
  process.once("SIGTERM", () => clearInterval(timer));
}
