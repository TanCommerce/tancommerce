import { siteOrigin } from "./checkout-host.ts";
import { getShopperIdentity } from "./shopper-session.ts";

const returnTo = "/seller/apply";

export type SellerEnrollmentOptions = {
  signUpUrl?: (returnTo: string) => string;
  signInUrl?: (returnTo: string) => string;
};

let enrollment: SellerEnrollmentOptions | undefined;
let countries: ReadonlyArray<string> | undefined;

/** Connect the host's account creation and sign-in pages to the seller application. */
export function configureSellerEnrollment(
  options?: SellerEnrollmentOptions,
  payoutCountries?: ReadonlyArray<string>,
) {
  enrollment = options;
  countries = payoutCountries && [
    ...new Set(payoutCountries.map((code) => code.trim().toUpperCase())),
  ];
}

export function sellerApplicationPayoutCountries() {
  return countries ?? null;
}

export async function sellerEnrollmentLinks(request: Request) {
  if (!enrollment || (await getShopperIdentity(request))?.kind === "account") {
    return null;
  }

  const origin = siteOrigin();
  function resolve(buildUrl?: (returnTo: string) => string) {
    const destination = buildUrl?.(returnTo);
    if (!destination) {
      return null;
    }
    const url = URL.parse(destination, origin ?? request.url);
    return url?.protocol === "https:" && !url.username && !url.password ? url.href : null;
  }

  const signUp = resolve(enrollment.signUpUrl);
  const signIn = resolve(enrollment.signInUrl);
  return signUp || signIn ? { signUp, signIn } : null;
}
