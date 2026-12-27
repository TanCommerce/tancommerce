import { expect, it } from "vite-plus/test";
import {
  admin,
  confirmShopper,
  operation,
  otherShopper,
  setItem,
  shopperIdentity,
} from "./offline-payment-fixture.ts";

it("blocks offline order creation for a guest after the policy changes", async () => {
  shopperIdentity.guestToken = otherShopper;
  await setItem(otherShopper, "offline-variant", 1);
  const checkout = await confirmShopper(otherShopper, "guest@example.test");
  const saved = await operation("tancommerceSaveGuestCheckoutSettings", {
    token: admin,
    method: "POST",
    input: { guestCheckoutEnabled: false, expectedVersion: "0" },
  });
  expect(saved.status).toBe(200);
  const result = await operation("tancommerceCreateOfflineOrder", {
    token: otherShopper,
    method: "POST",
    input: { checkoutId: checkout.id, method: "cod" },
  });
  expect(result.status).toBe(403);
  expect(await result.json()).toMatchObject({ error: { details: { reason: "ACCOUNT_REQUIRED" } } });
});
