// Loaded only by the disposable generated-storefront test host.
import { execFile } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { runEventDispatch } from "@tanstack/cms-core/server";
import { setMailAdapter } from "tancommerce";

setMailAdapter({
  async send(message) {
    const failing = existsSync(process.env.TANCOMMERCE_SMOKE_MAIL_FAIL);
    if (failing) {
      appendFileSync(
        process.env.TANCOMMERCE_SMOKE_MAILBOX,
        `${JSON.stringify({ failing, to: message.to, text: null })}\n`,
      );
      throw new Error("Simulated mail delivery failure");
    }
    if (process.env.TANCOMMERCE_SMOKE_LIVE_MAIL) {
      const dir = mkdtempSync(join(tmpdir(), "tancommerce-mail-"));
      try {
        const body = join(dir, "body.json");
        writeFileSync(
          body,
          JSON.stringify({
            from: { address: process.env.TANCOMMERCE_SMOKE_FROM },
            to: { address: message.to },
            subject: message.subject,
            text: message.text,
          }),
          { mode: 0o600 },
        );
        await promisify(execFile)("cf", ["email-sending", "send", "--body", `@${body}`]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
    appendFileSync(
      process.env.TANCOMMERCE_SMOKE_MAILBOX,
      `${JSON.stringify({ failing, to: message.to, text: message.text })}\n`,
    );
    return {};
  },
});

if (
  process.env.TANCOMMERCE_SMOKE_MAILBOX &&
  !process.argv.some((arg) => arg.endsWith("seed-demo.ts"))
) {
  const timer = setInterval(() => {
    void runEventDispatch({ now: new Date(Date.now() + 60_000).toISOString() }).catch(() => {});
  }, 250);
  timer.unref();
  process.once("SIGTERM", () => clearInterval(timer));
}
