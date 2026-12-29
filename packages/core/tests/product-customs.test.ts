import referenceCases from "../../../scripts/woocommerce-parity/fixtures/woo-11.4.1-customs-validation.json" with { type: "json" };
import { describe, expect, it } from "vite-plus/test";
import { normalizeProductCustomsField as normalize } from "../src/product-customs.ts";

describe("WooCommerce product customs values", () => {
  it("normalizes commodity codes without losing leading zeroes", () => {
    expect(normalize("customsCommodityCode", " 0012.34-56 ")).toBe("00123456");
    for (const value of ["12345", "123456789012345", "１２３４５６", "123456<script>"]) {
      expect(() => normalize("customsCommodityCode", value)).toThrow();
    }
  });
  it("checks the Woo country list and supports clearing", () => {
    expect(normalize("customsCountryOfOrigin", " ng ")).toBe("NG");
    expect(normalize("customsCountryOfOrigin", "XK")).toBe("XK");
    expect(normalize("customsCountryOfOrigin", null)).toBe("");
    expect(() => normalize("customsCountryOfOrigin", "ZZ")).toThrow();
  });
  it("accepts plain Unicode text and rejects markup, emoji and long descriptions", () => {
    expect(normalize("customsDescription", "  Café\n beans ")).toBe("Café beans");
    expect(normalize("customsDescription", "é".repeat(35))).toBe("é".repeat(35));
    for (const value of ["<b>shirt</b>", "shirt 👕", "brand ™", "x".repeat(36), 123]) {
      expect(() => normalize("customsDescription", value)).toThrow();
    }
  });
});

it("matches the executed WooCommerce 11.4.1 customs validator cases", () => {
  for (const { field, input, expected } of referenceCases) {
    if (
      field !== "customsCommodityCode" &&
      field !== "customsCountryOfOrigin" &&
      field !== "customsDescription"
    ) {
      throw new Error("Unknown reference field");
    }
    let actual: string | null;
    try {
      actual = normalize(field, input);
    } catch (error) {
      if (!(error instanceof TypeError)) {
        throw error;
      }
      actual = null;
    }
    expect(actual).toBe(expected);
  }
});
