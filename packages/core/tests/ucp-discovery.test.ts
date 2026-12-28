import { describe, expect, it } from "vite-plus/test";
import { buildUcpDiscoveryProfile } from "../src/ucp-discovery.ts";

const config = {
  enabled: true,
  merchantConsent: true,
  guestCheckout: true,
  storeOrigin: "https://store.example",
  restEndpoint: "https://store.example/ucp/v1",
  verifiedCapabilities: [
    "dev.ucp.shopping.catalog.search",
    "dev.ucp.shopping.catalog.lookup",
    "dev.ucp.shopping.cart",
    "dev.ucp.shopping.checkout",
  ] as Array<
    | "dev.ucp.shopping.catalog.search"
    | "dev.ucp.shopping.catalog.lookup"
    | "dev.ucp.shopping.cart"
    | "dev.ucp.shopping.checkout"
  >,
};

describe("UCP discovery", () => {
  it("requires merchant consent and opt in", () => {
    expect(buildUcpDiscoveryProfile({ ...config, enabled: false }).status).toBe("disabled");
    expect(buildUcpDiscoveryProfile({ ...config, merchantConsent: false }).status).toBe("disabled");
  });

  it("advertises only host-verified capabilities and omits checkout without guest checkout", () => {
    const result = buildUcpDiscoveryProfile({ ...config, guestCheckout: false });
    expect(result.status).toBe("ready");
    if (result.status !== "ready") {
      throw new Error("Profile unavailable");
    }
    expect(Object.keys(result.profile.ucp.capabilities)).toEqual(
      config.verifiedCapabilities.slice(0, 3),
    );
    expect(result.profile.ucp.payment_handlers).toEqual({});
    expect(result.profile.ucp.services["dev.ucp.shopping"][0]?.endpoint).toBe(config.restEndpoint);
    expect(buildUcpDiscoveryProfile({ ...config, verifiedCapabilities: [] }).status).toBe(
      "no_verified_capabilities",
    );
  });

  it("rejects unsafe or cross-origin endpoints and duplicate capabilities", () => {
    for (const restEndpoint of [
      "http://store.example/ucp",
      "https://evil.example/ucp",
      "https://user@store.example/ucp",
      "https://store.example/ucp?token=x",
    ]) {
      expect(buildUcpDiscoveryProfile({ ...config, restEndpoint }).status).toBe(
        "invalid_configuration",
      );
    }
    expect(
      buildUcpDiscoveryProfile({
        ...config,
        verifiedCapabilities: ["dev.ucp.shopping.cart", "dev.ucp.shopping.cart"],
      }).status,
    ).toBe("no_verified_capabilities");
  });
});
