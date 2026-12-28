import { afterEach, expect, test, vi } from "vite-plus/test";
import {
  configureSellerEnrollment,
  sellerEnrollmentLinks,
} from "../src/seller-enrollment.server.ts";
import { configureShopperIdentity } from "../src/shopper-session.ts";

const request = new Request("https://shop.example/seller/apply?returnTo=https://untrusted.example");

afterEach(() => {
  configureSellerEnrollment();
  configureShopperIdentity();
  vi.unstubAllEnvs();
});

test("offers host signup and sign-in with a fixed seller application return path", async () => {
  vi.stubEnv("TANCOMMERCE_SITE_ORIGIN", "https://shop.example");
  configureSellerEnrollment({
    signUpUrl: (path) => "/register?" + new URLSearchParams({ returnTo: path }),
    signInUrl: (path) =>
      "https://accounts.example/sign-in?" + new URLSearchParams({ returnTo: path }),
  });
  await expect(sellerEnrollmentLinks(request)).resolves.toEqual({
    signUp: "https://shop.example/register?returnTo=%2Fseller%2Fapply",
    signIn: "https://accounts.example/sign-in?returnTo=%2Fseller%2Fapply",
  });

  configureShopperIdentity(async () => "verified-owner");
  await expect(sellerEnrollmentLinks(request)).resolves.toBeNull();
});

test("omits enrollment when disabled or when destinations are unsafe", async () => {
  await expect(sellerEnrollmentLinks(request)).resolves.toBeNull();
  configureSellerEnrollment({
    signUpUrl: () => "javascript:alert(1)",
    signInUrl: () => "https://user:password@accounts.example/sign-in",
  });
  await expect(sellerEnrollmentLinks(request)).resolves.toBeNull();
});
