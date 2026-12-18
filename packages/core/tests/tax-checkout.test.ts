import { expect, it } from "vite-plus/test";
import { calculateCheckoutTax } from "../src/index.ts";
import type { TaxRateCandidate } from "../src/index.ts";

const rates: ReadonlyArray<TaxRateCandidate> = [
  { id: "standard", country: "US", region: "NY", priority: 1, rateBps: 1000, shipping: true },
  {
    id: "reduced",
    country: "US",
    region: "NY",
    priority: 1,
    rateBps: 500,
    taxClass: "reduced",
    shipping: false,
  },
];

const checkoutItems = [
  {
    variantId: "standard-shirt",
    productId: "shirt",
    quantity: 1,
    unitAmount: 1000,
    currency: "USD",
    lineSubtotal: 1000,
    taxStatus: "taxable",
    taxClass: "",
  },
  {
    variantId: "reduced-book",
    productId: "book",
    quantity: 1,
    unitAmount: 500,
    currency: "USD",
    lineSubtotal: 500,
    taxStatus: "taxable",
    taxClass: "reduced",
  },
  {
    variantId: "shipping-only",
    productId: "shipping-only-product",
    quantity: 1,
    unitAmount: 200,
    currency: "USD",
    lineSubtotal: 200,
    taxStatus: "shipping",
    taxClass: "reduced",
  },
] as const;

const checkoutCoupon = {
  code: "SAVE",
  discountType: "fixed_cart" as const,
  discount: 170,
  lineDiscounts: [
    { variantId: "standard-shirt", amount: 100 },
    { variantId: "reduced-book", amount: 50 },
    { variantId: "shipping-only", amount: 20 },
  ],
  ruleRevision: 1,
  freeShipping: false,
};

it("applies trusted coupon line discounts before exclusive product and shipping tax", () => {
  expect(
    calculateCheckoutTax({
      items: checkoutItems,
      coupon: checkoutCoupon,
      taxClassSlugs: ["reduced"],
      rates,
      destination: { country: "US", region: "NY" },
      priceBasis: "exclusive",
      shipping: { amount: 500, taxClass: { mode: "inherit", classOrder: ["reduced"] } },
    }),
  ).toEqual({
    priceBasis: "exclusive",
    lines: [
      {
        variantId: "standard-shirt",
        taxClass: "",
        amount: 900,
        netAmount: 900,
        taxes: [{ rateId: "standard", amount: 90 }],
        taxAmount: 90,
        grossAmount: 990,
      },
      {
        variantId: "reduced-book",
        taxClass: "reduced",
        amount: 450,
        netAmount: 450,
        taxes: [{ rateId: "reduced", amount: 23 }],
        taxAmount: 23,
        grossAmount: 473,
      },
      {
        variantId: "shipping-only",
        taxClass: "reduced",
        amount: 180,
        netAmount: 180,
        taxes: [],
        taxAmount: 0,
        grossAmount: 180,
      },
    ],
    shipping: {
      taxClass: "",
      amount: 500,
      netAmount: 500,
      taxes: [{ rateId: "standard", amount: 50 }],
      taxAmount: 50,
      grossAmount: 550,
    },
    taxAmount: 163,
  });
});

it("keeps products and saved shipping policies usable after a tax class is removed", () => {
  const result = calculateCheckoutTax({
    items: [
      {
        variantId: "retired-class-product",
        lineSubtotal: 1000,
        taxStatus: "taxable",
        taxClass: "retired",
      },
      {
        variantId: "active-class-product",
        lineSubtotal: 1000,
        taxStatus: "taxable",
        taxClass: "current",
      },
      {
        variantId: "standard-class-product",
        lineSubtotal: 1000,
        taxStatus: "taxable",
        taxClass: "",
      },
    ],
    taxClassSlugs: ["current"],
    removedTaxClassSlugs: ["retired"],
    rates: [
      { id: "standard-rate", country: "US", region: "NY", priority: 1, rateBps: 1000 },
      {
        id: "retired-rate",
        country: "US",
        region: "NY",
        priority: 1,
        rateBps: 2000,
        taxClass: "retired",
      },
      {
        id: "current-rate",
        country: "US",
        region: "NY",
        priority: 1,
        rateBps: 500,
        taxClass: "current",
      },
    ],
    destination: { country: "US", region: "NY" },
    priceBasis: "exclusive",
    shipping: { amount: 500, taxClass: { mode: "class", slug: "retired" } },
  });

  expect(result.lines[0]).toMatchObject({
    taxClass: "retired",
    amount: 1000,
    taxes: [],
    taxAmount: 0,
    grossAmount: 1000,
  });
  expect(result.shipping).toMatchObject({
    taxClass: "retired",
    amount: 500,
    taxes: [],
    taxAmount: 0,
    grossAmount: 500,
  });
  expect(result.lines[1]).toMatchObject({
    taxClass: "current",
    taxes: [{ rateId: "current-rate", amount: 50 }],
    taxAmount: 50,
  });
  expect(result.lines[2]).toMatchObject({
    taxClass: "",
    taxes: [{ rateId: "standard-rate", amount: 100 }],
    taxAmount: 100,
  });
  expect(result.taxAmount).toBe(150);
});

it("extracts inclusive product tax after coupon while calculating shipping tax exclusively", () => {
  expect(
    calculateCheckoutTax({
      items: [
        { variantId: "inclusive-product", lineSubtotal: 1100, taxStatus: "taxable", taxClass: "" },
      ],
      coupon: { discount: 100, lineDiscounts: [{ variantId: "inclusive-product", amount: 100 }] },
      taxClassSlugs: [],
      rates: [{ id: "standard", country: "GB", priority: 1, rateBps: 1000, shipping: true }],
      destination: { country: "GB" },
      priceBasis: "inclusive",
      shipping: { amount: 500, taxClass: { mode: "class", slug: "" } },
    }),
  ).toEqual({
    priceBasis: "inclusive",
    lines: [
      {
        variantId: "inclusive-product",
        taxClass: "",
        amount: 1000,
        netAmount: 909,
        taxes: [{ rateId: "standard", amount: 91 }],
        taxAmount: 91,
        grossAmount: 1000,
      },
    ],
    shipping: {
      taxClass: "",
      amount: 500,
      netAmount: 500,
      taxes: [{ rateId: "standard", amount: 50 }],
      taxAmount: 50,
      grossAmount: 550,
    },
    taxAmount: 141,
  });
});

it("replaces base tax on inclusive prices with the matched destination tax", () => {
  expect(
    calculateCheckoutTax({
      items: [
        {
          variantId: "inclusive-product",
          lineSubtotal: 12_000,
          taxStatus: "taxable",
          taxClass: "",
        },
      ],
      taxClassSlugs: [],
      rates: [
        { id: "uk-standard", country: "GB", priority: 1, rateBps: 2000 },
        { id: "fr-standard", country: "FR", priority: 1, rateBps: 1900 },
      ],
      baseDestination: { country: "GB" },
      destination: { country: "FR" },
      priceBasis: "inclusive",
      shipping: { amount: 0, taxClass: { mode: "none" } },
    }),
  ).toEqual({
    priceBasis: "inclusive",
    lines: [
      {
        variantId: "inclusive-product",
        taxClass: "",
        amount: 12_000,
        baseTaxAmount: 2000,
        netAmount: 10_000,
        taxes: [{ rateId: "fr-standard", amount: 1900 }],
        taxAmount: 1900,
        grossAmount: 11_900,
      },
    ],
    shipping: {
      taxClass: null,
      amount: 0,
      netAmount: 0,
      taxes: [],
      taxAmount: 0,
      grossAmount: 0,
    },
    taxAmount: 1900,
  });
});

it("removes base tax from an inclusive price for a trusted tax-exempt checkout and waives shipping tax", () => {
  const result = calculateCheckoutTax({
    items: [
      { variantId: "inclusive-product", lineSubtotal: 12_000, taxStatus: "taxable", taxClass: "" },
      { variantId: "untaxed-product", lineSubtotal: 500, taxStatus: "none", taxClass: "" },
    ],
    taxClassSlugs: [],
    rates: [
      { id: "uk-standard", country: "GB", priority: 1, rateBps: 2000 },
      { id: "fr-standard", country: "FR", priority: 1, rateBps: 1900 },
    ],
    baseDestination: { country: "GB" },
    destination: { country: "FR" },
    priceBasis: "inclusive",
    taxExempt: true,
    shipping: { amount: 500, taxClass: { mode: "class", slug: "" } },
  });

  expect(result).toEqual({
    priceBasis: "inclusive",
    lines: [
      {
        variantId: "inclusive-product",
        taxClass: "",
        baseTaxAmount: 2000,
        amount: 12_000,
        netAmount: 10_000,
        taxes: [],
        taxAmount: 0,
        grossAmount: 10_000,
      },
      {
        variantId: "untaxed-product",
        taxClass: "",
        baseTaxAmount: 0,
        amount: 500,
        netAmount: 500,
        taxes: [],
        taxAmount: 0,
        grossAmount: 500,
      },
    ],
    shipping: {
      taxClass: "",
      amount: 500,
      netAmount: 500,
      taxes: [],
      taxAmount: 0,
      grossAmount: 500,
    },
    taxAmount: 0,
  });
});

it("removes base tax before applying the coupon discount for an exempt inclusive price", () => {
  const result = calculateCheckoutTax({
    items: [
      { variantId: "inclusive-product", lineSubtotal: 12_000, taxStatus: "taxable", taxClass: "" },
    ],
    coupon: {
      discount: 1000,
      lineDiscounts: [{ variantId: "inclusive-product", amount: 1000 }],
    },
    taxClassSlugs: [],
    rates: [{ id: "uk-standard", country: "GB", priority: 1, rateBps: 2000 }],
    baseDestination: { country: "GB" },
    destination: { country: "GB" },
    priceBasis: "inclusive",
    taxExempt: true,
    shipping: { amount: 0, taxClass: { mode: "none" } },
  });

  expect(result.lines).toEqual([
    {
      variantId: "inclusive-product",
      taxClass: "",
      baseTaxAmount: 2000,
      amount: 11_000,
      netAmount: 9000,
      taxes: [],
      taxAmount: 0,
      grossAmount: 9000,
    },
  ]);
  expect(result.taxAmount).toBe(0);
});

it("requires a base tax destination before removing tax from an inclusive exempt price", () => {
  expect(() =>
    calculateCheckoutTax({
      items: [
        {
          variantId: "inclusive-product",
          lineSubtotal: 12_000,
          taxStatus: "taxable",
          taxClass: "",
        },
      ],
      taxClassSlugs: [],
      rates,
      destination: { country: "US", region: "NY" },
      priceBasis: "inclusive",
      taxExempt: true,
      shipping: { amount: 0, taxClass: { mode: "none" } },
    }),
  ).toThrow("Tax-exempt inclusive prices require a base destination");
});

it("waives exclusive product and shipping tax for a trusted tax-exempt checkout", () => {
  const result = calculateCheckoutTax({
    items: [
      { variantId: "exclusive-product", lineSubtotal: 1000, taxStatus: "taxable", taxClass: "" },
    ],
    taxClassSlugs: [],
    rates,
    destination: { country: "US", region: "NY" },
    priceBasis: "exclusive",
    taxExempt: true,
    shipping: { amount: 500, taxClass: { mode: "class", slug: "" } },
  });

  expect(result).toMatchObject({
    lines: [{ amount: 1000, netAmount: 1000, taxes: [], taxAmount: 0, grossAmount: 1000 }],
    shipping: { amount: 500, netAmount: 500, taxes: [], taxAmount: 0, grossAmount: 500 },
    taxAmount: 0,
  });
});

it("applies inclusive coupon allocations before replacing base tax", () => {
  const result = calculateCheckoutTax({
    items: [
      { variantId: "inclusive-product", lineSubtotal: 12_000, taxStatus: "taxable", taxClass: "" },
    ],
    coupon: { discount: 1000, lineDiscounts: [{ variantId: "inclusive-product", amount: 1000 }] },
    taxClassSlugs: [],
    rates: [
      { id: "uk-standard", country: "GB", priority: 1, rateBps: 2000 },
      { id: "fr-standard", country: "FR", priority: 1, rateBps: 1900 },
    ],
    baseDestination: { country: "GB" },
    destination: { country: "FR" },
    priceBasis: "inclusive",
    shipping: { amount: 0, taxClass: { mode: "none" } },
  });

  expect(result.lines[0]).toMatchObject({
    amount: 11_000,
    baseTaxAmount: 1833,
    netAmount: 9167,
    taxAmount: 1742,
    grossAmount: 10_909,
  });
});

it("removes the base tax when no destination rate applies and leaves non-taxable prices unchanged", () => {
  const result = calculateCheckoutTax({
    items: [
      { variantId: "outside-country", lineSubtotal: 12_000, taxStatus: "taxable", taxClass: "" },
      { variantId: "non-taxable", lineSubtotal: 12_000, taxStatus: "none", taxClass: "" },
    ],
    taxClassSlugs: [],
    rates: [{ id: "uk-standard", country: "GB", priority: 1, rateBps: 2000 }],
    baseDestination: { country: "GB" },
    destination: { country: "US" },
    priceBasis: "inclusive",
    shipping: { amount: 0, taxClass: { mode: "none" } },
  });

  expect(result.lines).toMatchObject([
    { amount: 12_000, baseTaxAmount: 2000, netAmount: 10_000, taxAmount: 0, grossAmount: 10_000 },
    { amount: 12_000, baseTaxAmount: 0, netAmount: 12_000, taxAmount: 0, grossAmount: 12_000 },
  ]);
});

it("inherits the configured shipping class order and excludes non-shipping rates", () => {
  const result = calculateCheckoutTax({
    items: [
      { variantId: "reduced-item", lineSubtotal: 100, taxStatus: "shipping", taxClass: "reduced" },
      { variantId: "luxury-item", lineSubtotal: 100, taxStatus: "shipping", taxClass: "luxury" },
      { variantId: "untaxed-item", lineSubtotal: 100, taxStatus: "none", taxClass: "" },
    ],
    taxClassSlugs: ["reduced", "luxury"],
    rates: [
      {
        id: "reduced",
        country: "GB",
        priority: 1,
        rateBps: 500,
        taxClass: "reduced",
        shipping: true,
      },
      {
        id: "luxury",
        country: "GB",
        priority: 1,
        rateBps: 2000,
        taxClass: "luxury",
        shipping: true,
      },
      {
        id: "standard-no-shipping",
        country: "GB",
        priority: 1,
        rateBps: 1000,
        shipping: false,
      },
    ],
    destination: { country: "GB" },
    priceBasis: "exclusive",
    shipping: { amount: 1000, taxClass: { mode: "inherit", classOrder: ["luxury", "reduced"] } },
  });

  expect(result.lines.map(({ taxAmount }) => taxAmount)).toEqual([0, 0, 0]);
  expect(result.shipping).toEqual({
    taxClass: "luxury",
    amount: 1000,
    netAmount: 1000,
    taxes: [{ rateId: "luxury", amount: 200 }],
    taxAmount: 200,
    grossAmount: 1200,
  });
  expect(result.taxAmount).toBe(200);
});

it("prefers the standard shipping tax class when the cart includes a standard-rate product", () => {
  const result = calculateCheckoutTax({
    items: [
      { variantId: "standard-item", lineSubtotal: 1000, taxStatus: "taxable", taxClass: "" },
      {
        variantId: "reduced-item",
        lineSubtotal: 1000,
        taxStatus: "taxable",
        taxClass: "reduced",
      },
      {
        variantId: "higher-additional-item",
        lineSubtotal: 1000,
        taxStatus: "taxable",
        taxClass: "luxury",
      },
    ],
    taxClassSlugs: ["reduced", "luxury"],
    rates: [
      { id: "standard-shipping", country: "GB", priority: 1, rateBps: 1000, shipping: true },
      {
        id: "reduced-shipping",
        country: "GB",
        priority: 1,
        rateBps: 500,
        taxClass: "reduced",
        shipping: true,
      },
      {
        id: "luxury-shipping",
        country: "GB",
        priority: 1,
        rateBps: 2000,
        taxClass: "luxury",
        shipping: true,
      },
    ],
    destination: { country: "GB" },
    priceBasis: "exclusive",
    shipping: { amount: 1000, taxClass: { mode: "inherit", classOrder: ["luxury", "reduced"] } },
  });

  expect(result.shipping).toEqual({
    taxClass: "",
    amount: 1000,
    netAmount: 1000,
    taxes: [{ rateId: "standard-shipping", amount: 100 }],
    taxAmount: 100,
    grossAmount: 1100,
  });
});

it("rejects a coupon line discount that exceeds its current server subtotal", () => {
  expect(() =>
    calculateCheckoutTax({
      items: [{ variantId: "variant", lineSubtotal: 100, taxStatus: "taxable", taxClass: "" }],
      coupon: { discount: 101, lineDiscounts: [{ variantId: "variant", amount: 101 }] },
      taxClassSlugs: [],
      rates,
      destination: { country: "US" },
      priceBasis: "exclusive",
      shipping: { amount: 0, taxClass: { mode: "none" } },
    }),
  ).toThrow(RangeError);
});

it("rejects discounts for lines absent from the server-derived cart", () => {
  expect(() =>
    calculateCheckoutTax({
      items: [{ variantId: "variant", lineSubtotal: 100, taxStatus: "taxable", taxClass: "" }],
      coupon: { discount: 1, lineDiscounts: [{ variantId: "other-variant", amount: 1 }] },
      taxClassSlugs: [],
      rates,
      destination: { country: "US" },
      priceBasis: "exclusive",
      shipping: { amount: 0, taxClass: { mode: "none" } },
    }),
  ).toThrow(TypeError);
});

it("rejects a cart or shipping policy that references an unpublished tax class", () => {
  expect(() =>
    calculateCheckoutTax({
      items: [
        { variantId: "variant", lineSubtotal: 100, taxStatus: "taxable", taxClass: "reduced" },
      ],
      taxClassSlugs: [],
      rates,
      destination: { country: "US" },
      priceBasis: "exclusive",
      shipping: { amount: 0, taxClass: { mode: "none" } },
    }),
  ).toThrow("Checkout tax class is not published: reduced");
});

it("rejects coupon line allocations that do not reconcile to the validated coupon total", () => {
  expect(() =>
    calculateCheckoutTax({
      items: [
        { variantId: "first", lineSubtotal: 100, taxStatus: "taxable", taxClass: "" },
        { variantId: "second", lineSubtotal: 100, taxStatus: "taxable", taxClass: "" },
      ],
      coupon: { discount: 10, lineDiscounts: [{ variantId: "first", amount: 10 }] },
      taxClassSlugs: [],
      rates,
      destination: { country: "US" },
      priceBasis: "exclusive",
      shipping: { amount: 0, taxClass: { mode: "none" } },
    }),
  ).toThrow(RangeError);
});

it("rejects a combined checkout tax total outside safe integer range", () => {
  const halfMax = Math.floor(Number.MAX_SAFE_INTEGER / 2) + 1;
  expect(() =>
    calculateCheckoutTax({
      items: [
        { variantId: "first", lineSubtotal: halfMax, taxStatus: "taxable", taxClass: "" },
        { variantId: "second", lineSubtotal: halfMax, taxStatus: "taxable", taxClass: "" },
      ],
      taxClassSlugs: [],
      rates: [{ id: "all", country: "US", priority: 1, rateBps: 10_000 }],
      destination: { country: "US" },
      priceBasis: "exclusive",
      shipping: { amount: 0, taxClass: { mode: "none" } },
    }),
  ).toThrow(RangeError);
});

it("rounds product tax after subtotal aggregation and assigns minor-unit remainders deterministically", () => {
  const input = {
    items: [
      { variantId: "first", lineSubtotal: 3, taxStatus: "taxable" as const, taxClass: "" },
      { variantId: "second", lineSubtotal: 3, taxStatus: "taxable" as const, taxClass: "" },
    ],
    taxClassSlugs: [],
    rates: [{ id: "standard", country: "US", priority: 1, rateBps: 1000 }],
    destination: { country: "US" },
    priceBasis: "exclusive" as const,
    rounding: "subtotal" as const,
    shipping: { amount: 0, taxClass: { mode: "none" as const } },
  } as Parameters<typeof calculateCheckoutTax>[0];

  expect(calculateCheckoutTax(input)).toEqual({
    priceBasis: "exclusive",
    lines: [
      {
        variantId: "first",
        taxClass: "",
        amount: 3,
        netAmount: 3,
        taxes: [{ rateId: "standard", amount: 1 }],
        taxAmount: 1,
        grossAmount: 4,
      },
      {
        variantId: "second",
        taxClass: "",
        amount: 3,
        netAmount: 3,
        taxes: [{ rateId: "standard", amount: 0 }],
        taxAmount: 0,
        grossAmount: 3,
      },
    ],
    shipping: {
      taxClass: null,
      amount: 0,
      netAmount: 0,
      taxes: [],
      taxAmount: 0,
      grossAmount: 0,
    },
    taxAmount: 1,
  });
});

it("keeps per-line rounding as the default and applies coupon allocation before subtotal rounding", () => {
  const items = [
    { variantId: "first", lineSubtotal: 3, taxStatus: "taxable" as const, taxClass: "" },
    { variantId: "second", lineSubtotal: 3, taxStatus: "taxable" as const, taxClass: "" },
  ];
  const common = {
    items,
    taxClassSlugs: [],
    rates: [{ id: "standard", country: "US", priority: 1, rateBps: 1000 }],
    destination: { country: "US" },
    priceBasis: "exclusive" as const,
    shipping: { amount: 0, taxClass: { mode: "none" as const } },
  };

  expect(calculateCheckoutTax(common).taxAmount).toBe(0);
  expect(
    calculateCheckoutTax({
      ...common,
      rounding: "subtotal",
      coupon: {
        discount: 1,
        lineDiscounts: [
          { variantId: "first", amount: 1 },
          { variantId: "second", amount: 0 },
        ],
      },
    }).lines.map(({ taxAmount }) => taxAmount),
  ).toEqual([0, 1]);
});

it("aggregates product and shipping tax at the subtotal boundary", () => {
  const result = calculateCheckoutTax({
    items: [{ variantId: "item", lineSubtotal: 3, taxStatus: "taxable", taxClass: "" }],
    taxClassSlugs: [],
    rates: [{ id: "standard", country: "US", priority: 1, rateBps: 1000, shipping: true }],
    destination: { country: "US" },
    priceBasis: "exclusive",
    rounding: "subtotal",
    shipping: { amount: 3, taxClass: { mode: "class", slug: "" } },
  });

  expect(result).toMatchObject({
    lines: [{ taxAmount: 1 }],
    shipping: { taxAmount: 0 },
    taxAmount: 1,
  });
});

it("rounds combined subtotal tax across multiple selected rates", () => {
  const result = calculateCheckoutTax({
    items: [{ variantId: "item", lineSubtotal: 4, taxStatus: "taxable", taxClass: "" }],
    taxClassSlugs: [],
    rates: [
      { id: "first", country: "US", priority: 1, rateBps: 1000 },
      { id: "second", country: "US", priority: 2, rateBps: 1000 },
    ],
    destination: { country: "US" },
    priceBasis: "exclusive",
    rounding: "subtotal",
    shipping: { amount: 0, taxClass: { mode: "none" } },
  });

  expect(result).toMatchObject({
    lines: [
      {
        taxes: [
          { rateId: "first", amount: 1 },
          { rateId: "second", amount: 0 },
        ],
        taxAmount: 1,
        grossAmount: 5,
      },
    ],
    taxAmount: 1,
  });
});

it("reconciles inclusive subtotal rounding to the entered gross amounts", () => {
  const result = calculateCheckoutTax({
    items: [
      { variantId: "first", lineSubtotal: 3, taxStatus: "taxable", taxClass: "" },
      { variantId: "second", lineSubtotal: 3, taxStatus: "taxable", taxClass: "" },
    ],
    taxClassSlugs: [],
    rates: [{ id: "standard", country: "US", priority: 1, rateBps: 1000 }],
    destination: { country: "US" },
    priceBasis: "inclusive",
    rounding: "subtotal",
    shipping: { amount: 0, taxClass: { mode: "none" } },
  });

  expect(result.lines).toMatchObject([
    { amount: 3, netAmount: 2, taxAmount: 1, grossAmount: 3 },
    { amount: 3, netAmount: 3, taxAmount: 0, grossAmount: 3 },
  ]);
  expect(result.taxAmount).toBe(1);
});
