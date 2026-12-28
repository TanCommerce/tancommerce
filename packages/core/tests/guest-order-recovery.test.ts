import { randomUUID } from "node:crypto";
import { commitDocument, getAs, listAs, runEventDispatch } from "@tanstack/cms-core/server";
import { expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import {
  consumeRecoveredDownloadDelivery,
  prepareRecoveredDownloadDelivery,
  setMailAdapter,
  handleGuestOrderRecovery,
} from "../src/index.ts";
import {
  checkoutEvent,
  confirm,
  confirmShopper,
  context,
  errors,
  guest,
  getQuoteVersion,
  op,
  origin,
  owner,
  recovery,
  setAdjustments,
  setItem,
  start,
  stripeFixture,
  webhook,
  webhookSecret,
  warn,
} from "./checkout-fixture.ts";

function call(
  path: string,
  input?: { orderReference: string; email: string } | { token?: string },
  cookie?: string,
) {
  const headers = new Headers();
  if (input) {
    headers.set("origin", origin);
    headers.set("content-type", "application/json");
  }
  if (cookie) {
    headers.set("cookie", cookie);
  }
  return handleGuestOrderRecovery(
    new Request(origin + "/checkout/recovery/" + path, {
      method: input ? "POST" : "GET",
      headers,
      body: input ? JSON.stringify(input) : undefined,
    }),
    recovery,
  );
}

it.each(["paid", "partially_refunded", "refunded"])(
  "issues a scoped guest order grant when payment status is %s",
  async (paymentStatus) => {
    await setItem(guest, "sand", 1);
    await setItem(owner, "sand", 1);
    const target = await confirmShopper(guest);
    const account = await confirmShopper(owner);
    const stripe = stripeFixture();
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
    await start(guest, target.id);
    await start(owner, account.id);
    for (const session of stripe.created.values()) {
      stripe.capture(session);
      expect(
        (await webhook(checkoutEvent("evt_recover" + session.id.slice(-1), session))).status,
      ).toBe(204);
    }
    const guestOrder = await getAs(context, { collection: "order", id: target.id });
    if (!guestOrder) {
      throw new Error("guest order missing");
    }
    await commitDocument(
      "order",
      target.id,
      {
        ...guestOrder.doc,
        paymentStatus,
        fulfillmentLedger: [
          {
            actorId: "private-staff",
            tracking: { carrier: "Parcel", number: "GUEST123" },
          },
          { tracking: { carrier: "Hidden", number: "VOID" }, voided: {} },
        ],
      },
      { ctx: context },
    );
    const mail = new Array<{ to: string | Array<string>; text: string }>();
    setMailAdapter({
      send: async (message) => {
        if (message.subject === "Recover your order") {
          mail.push(message);
        }
        return {};
      },
    });
    try {
      const responses = await Promise.all([
        call("request", { orderReference: target.id, email: "shopper@example.test" }),
        call("request", { orderReference: target.id, email: "wrong@example.test" }),
        call("request", { orderReference: account.id, email: "shopper@example.test" }),
        call("request", { orderReference: "nonexistent", email: "shopper@example.test" }),
      ]);
      expect(responses.map(({ status }) => status)).toEqual([202, 202, 202, 202]);
      expect(new Set(await Promise.all(responses.map((response) => response.text()))).size).toBe(1);
      expect(mail).toHaveLength(0);
      await runEventDispatch();
      expect(mail).toHaveLength(1);
      expect(mail[0].to).toBe("shopper@example.test");
      const token = mail[0].text.match(/#([A-Za-z0-9_-]+)/)?.[1];
      expect(token).toBeTruthy();
      expect((await call("order")).status).toBe(404);
      const claims = await Promise.all([call("redeem", { token }), call("redeem", { token })]);
      const success = claims.find(({ status }) => status === 303);
      expect(claims.filter(({ status }) => status === 303)).toHaveLength(1);
      const cookie = success?.headers.get("set-cookie") ?? "";
      expect(cookie).toContain("Secure");
      expect(cookie).toContain("HttpOnly");
      const viewed = await call(
        "order?orderReference=" + account.id,
        undefined,
        cookie.split(";")[0],
      );
      const view: unknown = await viewed.json();
      expect(view).toMatchObject({
        orderReference: target.id,
        amount: 2300,
        fulfillmentStatus: "ready",
        shipments: [{ id: "manual-fulfillment:0", status: "Fulfilled · Parcel GUEST123" }],
      });
      expect(JSON.stringify(view)).not.toContain("private-staff");
      expect(JSON.stringify(view)).not.toContain("VOID");
      const stored = (await listAs(context, { collection: "guest_order_recovery_request" })).items;
      expect(JSON.stringify(stored)).not.toContain("shopper@example.test");
      for (const collection of [
        "guest_order_recovery_request",
        "guest_order_recovery_link",
        "guest_order_recovery_grant",
      ]) {
        const records = await listAs(context, { collection });
        expect(records.items.length).toBeGreaterThan(0);
        for (const token of [undefined, guest, owner]) {
          const response = await op("get", {
            token,
            input: { collection, id: records.items[0].id },
          });
          expect(await response.json()).toEqual({ result: null });
          const listed = await op("list", { token, input: { collection } });
          expect(await listed.json()).toMatchObject({ result: { items: [], total: 0 } });
        }
      }
      expect((await getAs(context, { collection: "order", id: account.id }))?.doc.shopperKind).toBe(
        "account",
      );
      const time = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 30 * 60_000);
      try {
        expect((await call("order", undefined, cookie.split(";")[0])).status).toBe(404);
      } finally {
        time.mockRestore();
      }
    } finally {
      setMailAdapter(null);
    }
  },
);

it("recovers a zero-total guest order through its saved email without treating it as captured payment", async () => {
  const email = "free-order@example.test";
  await commitDocument("product", "mug", {
    title: "Mug",
    published: true,
    downloadFiles: [{ assetId: "private-manual", name: "Manual.pdf" }],
    downloadLimit: 1,
  });
  setAdjustments({ shipping: 0, discount: 2300, tax: 0 });
  await setItem(guest, "sand", 1);
  const confirmed = await confirm(guest, await getQuoteVersion(guest), randomUUID(), email);
  expect(confirmed.status).toBe(200);
  const result = z
    .object({ result: z.object({ id: z.string() }) })
    .parse(await confirmed.json()).result;
  expect(await getAs(context, { collection: "order", id: result.id })).toMatchObject({
    doc: { amount: 0, paymentStatus: "no_payment_required", customerEmail: email },
  });

  const mail = new Array<{ to: string | Array<string>; text: string }>();
  setMailAdapter({
    send: async (message) => {
      if (message.subject === "Recover your order") {
        mail.push(message);
      }
      return {};
    },
  });
  try {
    expect((await call("request", { orderReference: result.id, email })).status).toBe(202);
    await runEventDispatch();
    expect(mail).toHaveLength(1);
    expect(mail[0].to).toBe(email);
    const token = mail[0].text.match(/#([A-Za-z0-9_-]+)/)?.[1];
    expect(token).toBeTruthy();
    const redeemed = await call("redeem", { token });
    expect(redeemed.status).toBe(303);
    const cookie = redeemed.headers.get("set-cookie") ?? "";
    const viewed = await call("order", undefined, cookie.split(";")[0]);
    const body = await viewed.json();
    expect(body).toMatchObject({
      orderReference: result.id,
      amount: 0,
      currency: "USD",
      fulfillmentStatus: "ready",
      downloads: [{ fileName: "Manual.pdf", available: true }],
    });
    expect(JSON.stringify(body)).not.toContain("private-manual");
    const { grantId } = z
      .object({
        downloads: z.array(z.object({ grantId: z.string() })),
      })
      .parse(body).downloads[0];
    const url = origin + "/checkout/recovery/download/" + grantId;
    const request = new Request(url, { headers: { cookie: cookie.split(";")[0] } });
    await expect(
      prepareRecoveredDownloadDelivery(new Request(url), recovery, grantId),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    const prepared = await prepareRecoveredDownloadDelivery(request, recovery, grantId);
    expect(prepared.expectedDownloadCount).toBe(0);
    const expired = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 30 * 60_000);
    try {
      await expect(
        consumeRecoveredDownloadDelivery("tancommerce", request, recovery, grantId, 0),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    } finally {
      expired.mockRestore();
    }
    await expect(
      consumeRecoveredDownloadDelivery("tancommerce", request, recovery, grantId, 0),
    ).resolves.toMatchObject({ authorizedDownloads: 1 });
    await expect(
      prepareRecoveredDownloadDelivery(request, recovery, grantId),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  } finally {
    setMailAdapter(null);
  }
}, 20_000);

it("reconciles missing Stripe email, suppresses repeat requests, and rotates retried links", async () => {
  const recipient = "shopper@example.test";
  await setItem(guest, "sand", 1);
  const checkout = await confirmShopper(guest);
  const stripe = stripeFixture();
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  stripe.settings.customerEmail = null;
  await start(guest, checkout.id);
  const [session] = stripe.created.values();
  stripe.capture(session);
  expect((await webhook(checkoutEvent("evt_emaillater", session))).status).toBe(204);
  const paid = await getAs(context, { collection: "order", id: checkout.id });
  expect(paid?.doc.customerEmail).toBeFalsy();
  if (!paid) {
    throw new Error("Missing fixture order");
  }
  const legacy = { ...paid.doc };
  delete legacy.shopperKind;
  await commitDocument("order", "legacy-order", {
    ...legacy,
    orderNumber: "legacy",
    checkoutAttemptId: "legacy-order",
    stripePaymentIntentId: "pi_legacy",
  });
  stripe.settings.customerEmail = recipient;
  const links: Array<string> = [];
  setMailAdapter({
    send: async ({ subject, text }) => {
      if (subject !== "Recover your order") {
        return {};
      }
      links.push(text.match(/#([A-Za-z0-9_-]+)/)?.[1] ?? "");
      if (links.length === 1) {
        throw new Error(recipient + " " + links[0]);
      }
      return {};
    },
  });
  try {
    const input = { orderReference: checkout.id, email: recipient };
    const responses = await Promise.all([
      call("request", input),
      call("request", input),
      call("request", { ...input, orderReference: "legacy-order" }),
    ]);
    expect(responses.map(({ status }) => status)).toEqual([202, 202, 202]);
    expect(
      (await listAs(context, { collection: "guest_order_recovery_request" })).items,
    ).toHaveLength(2);
    expect((await runEventDispatch()).retried).toBe(1);
    expect(links).toHaveLength(1);
    const log = JSON.stringify([...warn.mock.calls, ...errors.mock.calls]);
    expect(log).not.toContain(recipient);
    expect(log).not.toContain(links[0]);
    await runEventDispatch({ now: new Date(Date.now() + 60_000).toISOString() });
    expect(links).toHaveLength(2);
    expect(links[1]).not.toBe(links[0]);
    expect((await call("redeem", { token: links[0] })).status).toBe(400);
    expect(
      (await getAs(context, { collection: "order", id: checkout.id }))?.doc.customerEmail,
    ).toBe(recipient);
    const time = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 15 * 60_000);
    try {
      expect((await call("redeem", { token: links[1] })).status).toBe(400);
    } finally {
      time.mockRestore();
    }
  } finally {
    setMailAdapter(null);
  }
});
