import { z } from "zod";
import { afterEach, expect, it, vi } from "vite-plus/test";
import {
  configureQuantityGuidance,
  loadQuantityGuidance,
} from "../src/quantity-guidance.server.ts";
import { quantityGuidanceFor, quantityGuidanceVariantIds } from "../src/quantity-guidance.ts";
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
