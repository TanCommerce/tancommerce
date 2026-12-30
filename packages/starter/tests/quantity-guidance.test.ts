import { z } from "zod";
import { afterEach, expect, it, vi } from "vite-plus/test";
import {
  configureQuantityGuidance,
  loadOrderQuantityGuidance,
  loadQuantityGuidance,
} from "../src/quantity-guidance.server.ts";
import {
  orderQuantityGuidanceLines,
  quantityGuidanceFor,
  quantityGuidanceLines,
  quantityGuidanceVariantIds,
} from "../src/quantity-guidance.ts";
import { cmsCheckoutRequest } from "../src/checkout-host.ts";

vi.mock("../src/checkout-host.ts", () => ({ cmsCheckoutRequest: vi.fn() }));

afterEach(() => {
  configureQuantityGuidance(false);
  vi.resetAllMocks();
});

const rule = { min: 2, max: null, step: null };
const request = new Request("https://shop.example.test/");

it("loads every displayed variant across batches and omits unrequested results", async () => {
  configureQuantityGuidance(true);
  const ids = Array.from({ length: 205 }, (_, index) => "variant-" + index);
  vi.mocked(cmsCheckoutRequest).mockImplementation(async (_request, operation, input) => {
    expect(operation).toBe("tancommerceGetQuantityRules");
    const batch = z.array(z.string()).parse(input.variantIds);
    return Response.json({
      result: [...batch.map((variantId) => ({ variantId, rule })), { variantId: "private", rule }],
    });
  });
  const result = await loadQuantityGuidance(request, [...ids, ids[0]]);
  expect(Object.keys(result)).toHaveLength(205);
  expect(result["variant-204"]).toEqual(rule);
  expect(Object.hasOwn(result, "private")).toBe(false);
  expect(
    vi
      .mocked(cmsCheckoutRequest)
      .mock.calls.map((call) => z.array(z.string()).parse(call[2].variantIds).length),
  ).toEqual([100, 100, 5]);
});

it("supports older extensions and handles unavailable guidance", async () => {
  configureQuantityGuidance(true);
  vi.mocked(cmsCheckoutRequest).mockImplementation(async (_request, operation) =>
    operation === "tancommerceGetQuantityRules"
      ? new Response(null, { status: 404 })
      : Response.json({ result: rule }),
  );
  expect(await loadQuantityGuidance(request, ["a", "b"])).toEqual({ a: rule, b: rule });
  vi.mocked(cmsCheckoutRequest).mockRejectedValue(new Error("unavailable"));
  expect(await loadQuantityGuidance(request, ["a"])).toEqual({});
  configureQuantityGuidance(false);
  expect(await loadQuantityGuidance(request, ["a"])).toEqual({});
});

it("includes grouped variants and ignores inherited guidance keys", () => {
  const variants = [{ id: "one" }];
  const products = [{ variants, groupedChildren: [{ variants: [{ id: "two" }] }] }];
  expect(quantityGuidanceVariantIds(products)).toEqual(["one", "two"]);
  expect(quantityGuidanceFor({}, "toString")).toBeNull();
});

it("validates order guidance and formats configured currency scales", async () => {
  configureQuantityGuidance(true);
  vi.mocked(cmsCheckoutRequest).mockResolvedValue(
    Response.json({
      result: { min: 3, max: null, minValue: 1234, maxValue: null, currency: "KWD" },
    }),
  );
  const rule = await loadOrderQuantityGuidance(request);
  expect(orderQuantityGuidanceLines(rule, "USD")).toEqual([
    "Eligible item quantity · minimum 3",
    "Eligible merchandise before coupons, tax, shipping and fees · minimum KWD 1.234",
    "Order value limits require KWD.",
  ]);
  expect(orderQuantityGuidanceLines(rule, "KWD")).toHaveLength(2);
  vi.mocked(cmsCheckoutRequest).mockResolvedValue(
    Response.json({ result: { min: null, max: null, minValue: 100 } }),
  );
  expect(await loadOrderQuantityGuidance(request)).toBeNull();
  vi.mocked(cmsCheckoutRequest).mockRejectedValue(new Error("unavailable"));
  expect(await loadOrderQuantityGuidance(request)).toBeNull();
  configureQuantityGuidance(false);
  expect(await loadOrderQuantityGuidance(request)).toBeNull();
});

it("distinguishes equal individual limits and category-wide multiples", () => {
  expect(
    quantityGuidanceLines({
      min: 2,
      max: 8,
      step: null,
      combineVariations: true,
      individualVariationRule: true,
      combinedProductRule: { min: 2, max: 8, step: null },
      categoryBoundsCombined: true,
      categoryRules: [{ categoryId: "bulk", min: null, max: 10, step: 3 }],
    }),
  ).toEqual([
    "Item quantity · minimum 2, maximum 8",
    "Combined product quantity · minimum 2, maximum 8",
    "Combined product category 1 · maximum 10",
    "Combined category quantity 1 · multiples of 3",
  ]);
});
