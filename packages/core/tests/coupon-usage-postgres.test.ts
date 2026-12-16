import { commitDocument, getAs, listAs } from "@tanstack/cms-core/server";
import { randomUUID } from "node:crypto";
import { expect, it } from "vite-plus/test";
import {
  confirm,
  context,
  getQuoteVersion,
  owner,
  otherShopper,
  op,
  setItem,
} from "./checkout-fixture.ts";

it.skipIf(!process.env.TANCOMMERCE_TEST_POSTGRES_URL)(
  "does not reserve beyond a coupon's global limit during concurrent PostgreSQL confirmations",
  async () => {
    await setItem(owner, "sand", 1);
    await setItem(otherShopper, "slate", 1);
    await commitDocument("coupon", "postgres-usage-limit", {
      code: "POSTGRES-USAGE-LIMIT",
      status: "active",
      discountType: "percent",
      amount: 1000,
      currency: "USD",
      usageLimit: 1,
      usageLimitPerUser: 0,
      published: false,
    });

    for (const token of [owner, otherShopper]) {
      const applied = await op("tancommerceApplyCoupon", {
        token,
        method: "POST",
        input: { code: "POSTGRES-USAGE-LIMIT" },
      });
      expect(applied.status).toBe(200);
    }

    const [firstVersion, secondVersion] = await Promise.all([
      getQuoteVersion(owner),
      getQuoteVersion(otherShopper),
    ]);
    const confirmations = await Promise.all([
      confirm(owner, firstVersion, randomUUID()),
      confirm(otherShopper, secondVersion, randomUUID()),
    ]);
    expect(confirmations.map(({ status }) => status).sort((left, right) => left - right)).toEqual([
      200, 409,
    ]);
    const rejected = confirmations.find(({ status }) => status === 409);
    expect(rejected && (await rejected.json())).toMatchObject({
      error: { details: { reason: "COUPON_UNAVAILABLE" } },
    });

    const attempts = await listAs(context, { collection: "checkout_attempt", populate: false });
    expect(attempts.items).toHaveLength(1);
    expect(attempts.items[0]?.doc).toMatchObject({ couponCode: "POSTGRES-USAGE-LIMIT" });
    expect(
      (await getAs(context, { collection: "coupon", id: "postgres-usage-limit" }))?.doc,
    ).toMatchObject({ usageLimit: 1 });
  },
  30_000,
);
