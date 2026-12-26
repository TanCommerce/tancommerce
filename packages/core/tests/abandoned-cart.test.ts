import { randomUUID } from "node:crypto";
import { commitDocument, getStorage } from "@tanstack/cms-core/server";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import { sendAbandonedCartReminders } from "../src/abandoned-cart.ts";
import { checkoutAttemptCollection } from "../src/collections/index.ts";
import { setMailAdapter } from "../src/mail.ts";
import type { MailMessage } from "../src/mail.ts";
import {
  confirm,
  context,
  getQuoteVersion,
  op,
  origin,
  otherShopper,
  owner,
  setItem,
  writeVariant,
} from "./checkout-fixture.ts";

afterEach(() => setMailAdapter(null));
const options = { origin, delayMinutes: 1 };
const email = "shopper@example.test";
const sendDue = () => sendAbandonedCartReminders("tancommerce", options, Date.now() + 61_000);

function inbox() {
  const messages: Array<MailMessage> = [];
  setMailAdapter({
    async send(message) {
      messages.push(message);
      return {};
    },
  });
  return messages;
}

function setConsent(optIn: boolean) {
  return op("tancommerceSetAbandonedCartConsent", {
    token: owner,
    method: "POST",
    input: optIn ? { optIn, email } : { optIn },
  });
}

function redeem(token: string, optOut = false) {
  return op("tancommerceRedeemAbandonedCart", {
    token: otherShopper,
    method: "POST",
    input: { token, optOut },
  });
}

it("sends only after affirmative consent and inactivity, then restores current prices once", async () => {
  const messages = inbox();
  await setItem(owner, "sand", 1);
  expect(await sendDue()).toEqual({ sent: 0, failed: 0 });
  expect((await setConsent(true)).status).toBe(200);
  expect(await sendAbandonedCartReminders("tancommerce", options)).toEqual({ sent: 0, failed: 0 });
  const sends = await Promise.all([sendDue(), sendDue()]);
  expect(sends.map(({ sent }) => sent).sort((left, right) => left - right)).toEqual([0, 1]);
  expect(sends.map(({ failed }) => failed)).toEqual([0, 0]);
  expect(messages).toHaveLength(1);
  expect(messages[0]?.to).toBe(email);
  const token = z.string().parse(messages[0]?.text.match(/recover#([A-Za-z0-9_-]{43})/)?.[1]);
  await writeVariant("sand", { priceCents: 3100 });
  const restored = await redeem(token);
  expect(restored.status, await restored.clone().text()).toBe(200);
  expect(await restored.json()).toMatchObject({
    result: { items: [{ variantId: "sand", unitAmount: 3100 }] },
  });
  expect((await redeem(token)).status).toBe(404);
  expect(await (await op("tancommerceGetCart", { token: owner })).json()).toMatchObject({
    result: { items: [] },
  });
});

it("suppresses reminders after opt-out and invalidates the emailed link on opt-out", async () => {
  const messages = inbox();
  await setItem(owner, "sand", 1);
  expect((await setConsent(true)).status).toBe(200);
  expect((await setConsent(false)).status).toBe(200);
  expect(await sendDue()).toEqual({ sent: 0, failed: 0 });
  expect(messages).toHaveLength(0);
  expect((await setConsent(true)).status).toBe(200);
  expect(await sendDue()).toEqual({ sent: 1, failed: 0 });
  const token = z.string().parse(messages[0]?.text.match(/#opt-out:([A-Za-z0-9_-]{43})/)?.[1]);
  expect((await redeem(token, true)).status).toBe(200);
  expect((await redeem(token)).status).toBe(404);
});

it("suppresses reminders for a completed purchase even if the original cart is still present", async () => {
  const messages = inbox();
  await setItem(owner, "sand", 1);
  expect((await setConsent(true)).status).toBe(200);
  const confirmed = await confirm(owner, await getQuoteVersion(owner), randomUUID());
  expect(confirmed.status).toBe(200);
  const { result } = z
    .object({ result: z.object({ id: z.string() }) })
    .parse(await confirmed.json());
  const storage = await getStorage();
  const attempt = await storage.getDocument(checkoutAttemptCollection.name, result.id);
  if (!attempt) {
    throw new Error("Missing checkout attempt.");
  }
  await commitDocument(
    checkoutAttemptCollection.name,
    result.id,
    {
      ...attempt.doc,
      paymentStatus: "paid",
      reservationState: "consumed",
    },
    {
      ctx: context,
      expectedRevision: z.int().positive().parse(attempt.doc._revision),
      expectedPendingVersion: 0,
    },
  );
  expect(await sendDue()).toEqual({ sent: 0, failed: 0 });
  expect(messages).toHaveLength(0);
});

it("blocks a link after the shopper completes payment", async () => {
  const messages = inbox();
  await setItem(owner, "sand", 1);
  expect((await setConsent(true)).status).toBe(200);
  expect(await sendDue()).toMatchObject({ sent: 1 });
  const token = z.string().parse(messages[0]?.text.match(/recover#([A-Za-z0-9_-]{43})/)?.[1]);
  const confirmed = await confirm(owner, await getQuoteVersion(owner), randomUUID());
  const { result } = z
    .object({ result: z.object({ id: z.string() }) })
    .parse(await confirmed.json());
  const storage = await getStorage();
  const attempt = await storage.getDocument(checkoutAttemptCollection.name, result.id);
  if (!attempt) {
    throw new Error("Missing checkout attempt.");
  }
  await commitDocument(
    checkoutAttemptCollection.name,
    result.id,
    {
      ...attempt.doc,
      paymentStatus: "paid",
      reservationState: "consumed",
    },
    {
      ctx: context,
      expectedRevision: z.int().positive().parse(attempt.doc._revision),
      expectedPendingVersion: 0,
    },
  );

  expect((await redeem(token)).status).toBe(404);
  expect(await (await op("tancommerceGetCart", { token: otherShopper })).json()).toMatchObject({
    result: { items: [] },
  });
});

it("leaves a nonempty destination cart intact and consumes concurrent attempts at most once", async () => {
  const messages = inbox();
  await setItem(owner, "sand", 1);
  await setItem(otherShopper, "sand", 2);
  expect((await setConsent(true)).status).toBe(200);
  expect(await sendDue()).toMatchObject({ sent: 1 });
  const token = z.string().parse(messages[0]?.text.match(/recover#([A-Za-z0-9_-]{43})/)?.[1]);
  expect((await redeem(token)).status).toBe(409);
  expect(await (await op("tancommerceGetCart", { token: otherShopper })).json()).toMatchObject({
    result: { items: [{ quantity: 2 }] },
  });
  await setItem(otherShopper, "sand", 0);
  const results = await Promise.all([redeem(token), redeem(token)]);
  expect(results.filter(({ status }) => status === 200)).toHaveLength(1);
  expect((await redeem(token)).status).toBe(404);
});

it("requires renewed consent after a cart edit and rejects an expired restore link", async () => {
  const messages = inbox();
  await setItem(owner, "sand", 1);
  expect((await setConsent(true)).status).toBe(200);
  await setItem(owner, "sand", 2);
  expect(await sendDue()).toMatchObject({ sent: 0 });
  expect((await setConsent(true)).status).toBe(200);
  expect(await sendDue()).toMatchObject({ sent: 1 });
  const token = z.string().parse(messages[0]?.text.match(/recover#([A-Za-z0-9_-]{43})/)?.[1]);
  const elapsed = Date.now() + 8 * 24 * 60 * 60 * 1000;
  const clock = vi.spyOn(Date, "now").mockReturnValue(elapsed);
  try {
    expect((await redeem(token)).status).toBe(404);
  } finally {
    clock.mockRestore();
  }
  expect(await (await op("tancommerceGetCart", { token: otherShopper })).json()).toMatchObject({
    result: { items: [] },
  });
});
