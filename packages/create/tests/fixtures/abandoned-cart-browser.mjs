import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const emails = ["restore@example.test", "opt-out@example.test"];

async function withBrowser(verify) {
  const entry = process.env.TANCOMMERCE_TEST_PLAYWRIGHT_MODULE;
  assert.ok(entry, "Set TANCOMMERCE_TEST_PLAYWRIGHT_MODULE to Playwright's installed index.mjs");
  const { chromium } = await import(pathToFileURL(entry).href);
  const browser = await chromium.launch();
  try {
    await verify(browser);
  } finally {
    await browser.close();
  }
}

export async function optIntoCartReminders(origin) {
  await withBrowser(async (browser) => {
    for (const email of emails) {
      const context = await browser.newContext({ ignoreHTTPSErrors: true });
      const response = await context.request.post(origin + "/checkout/cart", {
        form: { variantId: "demo-stoneware-mug-sand" },
        headers: { origin },
        maxRedirects: 0,
      });
      assert.equal(response.status(), 303);
      const page = await context.newPage();
      page.on("pageerror", (error) => process.stderr.write((error.stack ?? error.message) + "\n"));
      await page.goto(origin + "/checkout");
      await page.getByText("$24.00", { exact: true }).first().waitFor();
      await page.getByLabel("Email for a one-time cart reminder").fill(email);
      // The button stays disabled until the hydrated form receives the email.
      await page
        .getByRole("button", { name: "Email me a reminder" })
        .and(page.locator(":enabled"))
        .waitFor();
      const consent = await Promise.all([
        page.waitForResponse((response) =>
          response.url().endsWith("/tancommerceSetAbandonedCartConsent"),
        ),
        page.getByRole("button", { name: "Email me a reminder" }).click(),
      ]);
      assert.equal(consent[0].status(), 200);
      await page.getByText("Reminder preference saved for this cart.").waitFor();
      await context.close();
    }
  });
}

export async function verifyEmailedCartLinks(origin, mailbox) {
  const messages = readFileSync(mailbox, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.equal(messages.length, 2);
  const emailLink = (email, optOut = false) => {
    const message = messages.find(({ to }) => to === email);
    assert.ok(message);
    const link = message.text.match(
      optOut
        ? /https:\/\/[^\s]+\/cart\/recover#opt-out:[A-Za-z0-9_-]{43}/
        : /https:\/\/[^\s]+\/cart\/recover#[A-Za-z0-9_-]{43}/,
    )?.[0];
    assert.ok(link);
    assert.equal(new URL(link).origin, origin);
    return link;
  };

  await withBrowser(async (browser) => {
    const restore = emailLink(emails[0]);
    const optedOutRestore = emailLink(emails[1]);
    const optOut = emailLink(emails[1], true);
    const page = await browser.newPage({ ignoreHTTPSErrors: true });
    await page.goto(optOut);
    await page.getByRole("button", { name: "Turn off reminder" }).click();
    await page.getByText("Cart reminder turned off.").waitFor();

    await page.goto(optedOutRestore);
    await page.getByRole("button", { name: "Restore cart" }).click();
    await page.getByText("This cart recovery link is unavailable.").waitFor();

    await page.goto(restore);
    const restoreButton = page.getByRole("button", { name: "Restore cart" });
    await restoreButton.waitFor();
    assert.equal(new URL(page.url()).hash, "");
    await restoreButton.click();
    await page.waitForURL(origin + "/checkout");
    await page.getByText("$31.00", { exact: true }).first().waitFor();
    assert.equal(await page.getByText("$24.00", { exact: true }).count(), 0);

    const fresh = await browser.newPage({ ignoreHTTPSErrors: true });
    await fresh.goto(restore);
    await fresh.getByRole("button", { name: "Restore cart" }).click();
    await fresh.getByText("This cart recovery link is unavailable.").waitFor();
  });
}
