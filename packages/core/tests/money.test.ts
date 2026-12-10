import { describe, expect, it } from "vite-plus/test";
import { add, equals, formatMoney, money, multiply, subtract, sum, zero } from "../src/money.ts";

describe("money", () => {
  it("creates integer minor-unit amounts", () => {
    expect(money("usd", 199)).toEqual({ currency: "USD", amount: 199 });
  });

  it("rejects floats", () => {
    expect(() => money("USD", 1.5)).toThrow(/integer/);
  });

  it("rejects invalid currency codes", () => {
    expect(() => money("US", 100)).toThrow(/currency/i);
  });

  it("adds and subtracts same-currency values", () => {
    const a = money("USD", 500);
    const b = money("USD", 200);
    expect(add(a, b)).toEqual({ currency: "USD", amount: 700 });
    expect(subtract(a, b)).toEqual({ currency: "USD", amount: 300 });
  });

  it("refuses cross-currency arithmetic", () => {
    expect(() => add(money("USD", 100), money("EUR", 100))).toThrow(/Cross-currency/);
  });

  it("multiplies and sums", () => {
    expect(multiply(money("USD", 333), 2)).toEqual({
      currency: "USD",
      amount: 666,
    });
    expect(sum("USD", [100, 50, 25])).toEqual({ currency: "USD", amount: 175 });
  });

  it("formats and compares", () => {
    expect(formatMoney(money("USD", 199))).toMatch(/\$1\.99/);
    expect(equals(money("USD", 0), zero("USD"))).toBe(true);
  });
});
