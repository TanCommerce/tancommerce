import { publicContext, getStorage } from "@tanstack/cms-core/server";
import type { CmsOpContext } from "@tanstack/cms-core";
import { expect, it } from "vite-plus/test";
import { z } from "zod";
import { marketplaceSellerCouponOps } from "../src/marketplace-seller-coupon-ops.ts";
import "./checkout-fixture.ts";

function seller(userId: string): CmsOpContext {
  return {
    actor: "api",
    request: new Request("https://store.example.test"),
    access: publicContext(),
    session: {
      isAuthenticated: true,
      isAdmin: false,
      role: "seller",
      user: { id: userId },
      permissions: [],
    },
  };
}

it("lists and changes only the server-authorized seller's coupons", async () => {
  const grants = new Map([
    ["seller-a", { sellerId: "a", marketplaceId: "market-a" }],
    ["seller-b", { sellerId: "b", marketplaceId: "market-a" }],
    ["same-seller-other-market", { sellerId: "a", marketplaceId: "market-b" }],
  ]);
  const [list, save] = marketplaceSellerCouponOps(
    async ({ session }) => grants.get(session.user?.id ?? "") ?? null,
  );
  const terms = {
    code: "FIRST-SELLER",
    status: "active" as const,
    discountType: "percent" as const,
    amount: 1000,
    freeShipping: false,
    usageLimit: 1,
    startsAt: "2027-01-01T00:00:00Z",
  };
  const forged = { ...terms, marketplaceSeller: { sellerId: "a" } };
  await expect(save.run(forged, seller("seller-b"))).rejects.toThrow();
  const created = z
    .object({ couponId: z.string(), revision: z.int().positive() })
    .parse(await save.run(terms, seller("seller-a")));
  expect(await list.run({ offset: 0 }, seller("seller-a"))).toMatchObject({
    items: [{ couponId: created.couponId, code: terms.code, amount: 1000, status: "active" }],
    nextOffset: null,
  });
  const storage = await getStorage();
  expect((await storage.getDocument("coupon", created.couponId))?.doc).toMatchObject({
    published: false,
    marketplaceSeller: { sellerId: "a", marketplaceId: "market-a" },
  });

  await expect(
    save.run({ ...terms, code: " first-seller " }, seller("seller-b")),
  ).rejects.toThrow();
  for (const userId of ["seller-b", "same-seller-other-market"]) {
    expect(await list.run({ offset: 0 }, seller(userId))).toEqual({ items: [], nextOffset: null });
    await expect(
      save.run({ ...terms, ...created, status: "disabled" }, seller(userId)),
    ).rejects.toThrow("Coupon not found");
  }
  await expect(list.run({ offset: 0 }, seller("unknown"))).rejects.toThrow(
    "Seller coupon access is required",
  );
  await expect(
    save.run({ ...terms, ...created, code: "NEW-CODE" }, seller("seller-a")),
  ).rejects.toThrow("changed");

  expect(
    await save.run(
      { ...terms, ...created, startsAt: undefined, status: "disabled", amount: 1250 },
      seller("seller-a"),
    ),
  ).toMatchObject({
    couponId: created.couponId,
    revision: created.revision + 1,
  });
  expect(await list.run({ offset: 0 }, seller("seller-a"))).toMatchObject({
    items: [{ code: terms.code, amount: 1250, status: "disabled", startsAt: undefined }],
  });
  await expect(save.run({ ...terms, ...created }, seller("seller-a"))).rejects.toThrow("changed");
  const waiver = { ...terms, code: "MY-FREE-SHIPPING", amount: 0, freeShipping: true };
  await expect(save.run(waiver, seller("seller-a"))).rejects.toThrow("valid coupon terms");
  const [listWithShipping, saveWithShipping] = marketplaceSellerCouponOps(
    async () => ({ sellerId: "a", marketplaceId: "market-a" }),
    true,
  );
  await expect(saveWithShipping.run(waiver, seller("seller-a"))).resolves.toHaveProperty(
    "couponId",
  );
  expect(await listWithShipping.run({ offset: 0 }, seller("seller-a"))).toMatchObject({
    sellerFreeShipping: true,
    items: expect.arrayContaining([
      expect.objectContaining({ code: waiver.code, freeShipping: true }),
    ]),
  });
});
