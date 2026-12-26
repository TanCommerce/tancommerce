import { appendFileSync } from "node:fs";
import { setMailAdapter } from "tancommerce";

setMailAdapter({
  async send(message) {
    appendFileSync(process.env.TANCOMMERCE_SMOKE_MAILBOX, JSON.stringify(message) + "\n", {
      mode: 0o600,
    });
    return {};
  },
});

if (process.argv.some((arg) => arg.endsWith("send-cart-reminders.ts"))) {
  const currentTime = Date.now;
  Date.now = () => currentTime() + 4 * 60 * 60 * 1000 + 60_000;
}
