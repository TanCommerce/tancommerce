import { afterEach, expect, it, vi } from "vite-plus/test";
import "./checkout-host-fixture.ts";
import {
  configureStripeBilling,
  stripeStaffCoolingOffNotice,
} from "../src/stripe-billing.server.ts";

const origin = "https://store.example.test";

afterEach(() => {
  configureStripeBilling();
});

it("requires CMS staff publish permission and same-origin POST before notice delivery", async () => {
  configureStripeBilling({
    secretKey: "sk_test_coolingoffstaff",
    webhookSecret: "whsec_coolingoffstaff",
    priceId: "price_coolingoffstaff",
    planLabel: "Test plan",
    resolveCustomer: async () => null,
  });
  const fetch = vi.fn<typeof globalThis.fetch>();
  vi.stubGlobal("fetch", fetch);
  const signupId = "0ef9274b-55d8-4c3b-809e-13faf7417051";
  const requestId = "0ef9274b-55d8-4c3b-809e-13faf7417052";

  await expect(
    stripeStaffCoolingOffNotice(
      new Request(`${origin}/admin/stripe-subscriptions`, { method: "POST" }),
      { signupId, requestId },
    ),
  ).resolves.toEqual({ status: "forbidden" });
  await expect(
    stripeStaffCoolingOffNotice(
      new Request(`${origin}/admin/stripe-subscriptions`, {
        method: "POST",
        headers: { cookie: "test-staff=admin", origin: "https://attacker.example" },
      }),
      { signupId, requestId },
    ),
  ).resolves.toEqual({ status: "forbidden" });
  expect(fetch).not.toHaveBeenCalled();
});
