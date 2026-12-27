import { expect, it } from "vite-plus/test";
import { orderRefundDigest } from "../src/order-refund-ops.ts";
import {
  readOrderRefundComponentOptions,
  resolveOrderRefundComponents,
} from "../src/order-refund-components.ts";

const quote = {
  currency: "USD",
  payableAmount: 2937,
  subtotal: 2500,
  items: [
    { variantId: "taxed-product", quantity: 2, lineSubtotal: 2000 },
    { variantId: "zero-rate-product", quantity: 1, lineSubtotal: 500 },
  ],
  adjustments: {
    shipping: 300,
    discount: 0,
    tax: 219,
    taxBreakdown: {
      priceBasis: "inclusive" as const,
      lines: [
        {
          variantId: "taxed-product",
          taxClass: "standard",
          amount: 2000,
          netAmount: 1818,
          taxes: [{ rateId: 1, amount: 182 }],
          taxAmount: 182,
          grossAmount: 2000,
        },
        {
          variantId: "zero-rate-product",
          taxClass: "standard",
          amount: 500,
          netAmount: 500,
          taxes: [{ rateId: 2, amount: 0 }],
          taxAmount: 0,
          grossAmount: 500,
        },
      ],
      shipping: {
        taxClass: "standard",
        amount: 300,
        netAmount: 300,
        taxes: [{ rateId: 1, amount: 27 }],
        taxAmount: 27,
        grossAmount: 327,
      },
      taxAmount: 219,
    },
    fees: [
      {
        id: "service-fee",
        name: "Service fee",
        amount: 100,
        taxable: true,
        taxClass: "standard",
        taxes: [{ rateId: 1, amount: 10 }],
        taxAmount: 10,
        grossAmount: 110,
      },
    ],
  },
};
const orderItems = [
  { variantId: "taxed-product", quantity: 2, unitAmount: 1000 },
  { variantId: "zero-rate-product", quantity: 1, unitAmount: 500 },
];

it("allocates selected item, shipping and fee totals from the saved checkout tax breakdown", () => {
  const components = resolveOrderRefundComponents({
    selection: {
      items: [{ variantId: "zero-rate-product" }],
      shipping: false,
      fees: ["service-fee"],
    },
    quote,
    orderItems,
    orderAmount: 2937,
    currency: "USD",
    amount: 610,
    entries: [],
  });

  expect(components).toEqual({
    items: [
      {
        variantId: "zero-rate-product",
        quantity: 1,
        amount: 500,
        taxAmount: 0,
        taxes: [{ rateId: 2, amount: 0 }],
      },
    ],
    fees: [{ id: "service-fee", amount: 110, taxAmount: 10, taxes: [{ rateId: 1, amount: 10 }] }],
  });

  expect(
    readOrderRefundComponentOptions({
      quote,
      orderItems,
      orderAmount: 2937,
      currency: "USD",
      entries: [{ amount: 610, status: "recorded", components }],
    }),
  ).toEqual({
    required: true,
    items: [
      {
        variantId: "taxed-product",
        quantity: 2,
        amount: 2000,
        taxAmount: 182,
        sourceQuantity: 2,
        sourceAmount: 2000,
        closeRoundingResidue: true,
      },
    ],
    shipping: { amount: 327, taxAmount: 27 },
    fees: [],
  });
});

it("rejects a component amount that differs from the saved order snapshot", () => {
  expect(() =>
    resolveOrderRefundComponents({
      selection: {
        items: [{ variantId: "taxed-product" }],
        shipping: true,
        fees: [],
      },
      quote,
      orderItems,
      orderAmount: 2937,
      currency: "USD",
      amount: 2299,
      entries: [],
    }),
  ).toThrow("Refund amount must equal the selected order components.");
});

it("does not expose component selection after an amount-only refund", () => {
  expect(
    readOrderRefundComponentOptions({
      quote,
      orderItems,
      orderAmount: 2910,
      currency: "USD",
      entries: [{ amount: 100, status: "recorded" }],
    }),
  ).toBeNull();
});

it("fails closed when an aggregate tax total has no saved component breakdown", () => {
  const unsupportedQuote = {
    currency: "USD",
    payableAmount: 2937,
    items: quote.items,
    adjustments: { shipping: 300, discount: 0, tax: 219 },
  };
  expect(
    readOrderRefundComponentOptions({
      quote: unsupportedQuote,
      orderItems,
      orderAmount: 2937,
      currency: "USD",
      entries: [],
    }),
  ).toBeNull();
});

it("fails closed when saved shipping tax inputs do not match the selected shipping amount", () => {
  const malformedQuote = {
    ...quote,
    adjustments: {
      ...quote.adjustments,
      taxBreakdown: {
        ...quote.adjustments.taxBreakdown,
        shipping: { ...quote.adjustments.taxBreakdown.shipping, amount: 299 },
      },
    },
  };

  expect(
    readOrderRefundComponentOptions({
      quote: malformedQuote,
      orderItems,
      orderAmount: 2937,
      currency: "USD",
      entries: [],
    }),
  ).toBeNull();
});

it("rejects a second refund of a component already allocated in the ledger", () => {
  const firstRefund = resolveOrderRefundComponents({
    selection: { items: [{ variantId: "zero-rate-product" }], shipping: false, fees: [] },
    quote,
    orderItems,
    orderAmount: 2937,
    currency: "USD",
    amount: 500,
    entries: [],
  });

  expect(() =>
    resolveOrderRefundComponents({
      selection: { items: [{ variantId: "zero-rate-product" }], shipping: false, fees: [] },
      quote,
      orderItems,
      orderAmount: 2937,
      currency: "USD",
      amount: 500,
      entries: [{ amount: 500, status: "recorded", components: firstRefund }],
    }),
  ).toThrow("A selected order item is no longer refundable.");
});

it("allocates a partial quantity from saved inclusive tax values without trusting client totals", () => {
  const components = resolveOrderRefundComponents({
    selection: { items: [{ variantId: "taxed-product", quantity: 1 }], shipping: false, fees: [] },
    quote,
    orderItems,
    orderAmount: 2937,
    currency: "USD",
    amount: 1000,
    entries: [],
  });

  expect(components).toEqual({
    items: [
      {
        variantId: "taxed-product",
        quantity: 1,
        amount: 1000,
        taxAmount: 91,
        taxes: [{ rateId: 1, amount: 91 }],
      },
    ],
    fees: [],
  });
  expect(() =>
    resolveOrderRefundComponents({
      selection: {
        items: [{ variantId: "taxed-product", quantity: 1, amount: 1, taxAmount: 0 }],
        shipping: false,
        fees: [],
      },
      quote,
      orderItems,
      orderAmount: 2937,
      currency: "USD",
      amount: 1000,
      entries: [],
    }),
  ).toThrow();
});

it("uses WooCommerce 11.3.2 quantity rounding and closes only rounding residue on the final unit", () => {
  const threeUnitQuote = {
    currency: "USD",
    payableAmount: 100,
    items: [{ variantId: "three-unit-product", quantity: 3, lineSubtotal: 100 }],
  };
  const threeUnitOrderItems = [{ variantId: "three-unit-product", quantity: 3, unitAmount: 33 }];
  const first = resolveOrderRefundComponents({
    selection: {
      items: [{ variantId: "three-unit-product", quantity: 1 }],
      shipping: false,
      fees: [],
    },
    quote: threeUnitQuote,
    orderItems: threeUnitOrderItems,
    orderAmount: 100,
    currency: "USD",
    amount: 33,
    entries: [],
  });
  const second = resolveOrderRefundComponents({
    selection: {
      items: [{ variantId: "three-unit-product", quantity: 1 }],
      shipping: false,
      fees: [],
    },
    quote: threeUnitQuote,
    orderItems: threeUnitOrderItems,
    orderAmount: 100,
    currency: "USD",
    amount: 33,
    entries: [{ amount: 33, status: "recorded", components: first }],
  });
  const final = resolveOrderRefundComponents({
    selection: {
      items: [{ variantId: "three-unit-product", quantity: 1 }],
      shipping: false,
      fees: [],
    },
    quote: threeUnitQuote,
    orderItems: threeUnitOrderItems,
    orderAmount: 100,
    currency: "USD",
    amount: 34,
    entries: [
      { amount: 33, status: "recorded", components: first },
      { amount: 33, status: "recorded", components: second },
    ],
  });

  expect([first.items[0]?.amount, second.items[0]?.amount, final.items[0]?.amount]).toEqual([
    33, 33, 34,
  ]);
});

it("keeps an off-schedule prior amount out of the final quantity estimate", () => {
  const threeUnitQuote = {
    currency: "USD",
    payableAmount: 100,
    items: [{ variantId: "three-unit-product", quantity: 3, lineSubtotal: 100 }],
  };
  const threeUnitOrderItems = [{ variantId: "three-unit-product", quantity: 3, unitAmount: 33 }];
  const prior = {
    amount: 30,
    status: "recorded" as const,
    components: {
      items: [
        {
          variantId: "three-unit-product",
          quantity: 1,
          amount: 30,
          taxAmount: 0,
          taxes: [],
        },
      ],
      fees: [],
    },
  };

  expect(
    readOrderRefundComponentOptions({
      quote: threeUnitQuote,
      orderItems: threeUnitOrderItems,
      orderAmount: 100,
      currency: "USD",
      entries: [prior],
    })?.items[0]?.closeRoundingResidue,
  ).toBe(false);

  const components = resolveOrderRefundComponents({
    selection: {
      items: [{ variantId: "three-unit-product", quantity: 2 }],
      shipping: false,
      fees: [],
    },
    quote: threeUnitQuote,
    orderItems: threeUnitOrderItems,
    orderAmount: 100,
    currency: "USD",
    amount: 67,
    entries: [prior],
  });
  expect(components.items[0]).toMatchObject({ quantity: 2, amount: 67 });
});

it("rejects a partial quantity above the remaining quantity and invalid quantities", () => {
  const previous = resolveOrderRefundComponents({
    selection: { items: [{ variantId: "taxed-product", quantity: 1 }], shipping: false, fees: [] },
    quote,
    orderItems,
    orderAmount: 2937,
    currency: "USD",
    amount: 1000,
    entries: [],
  });

  expect(() =>
    resolveOrderRefundComponents({
      selection: {
        items: [{ variantId: "taxed-product", quantity: 2 }],
        shipping: false,
        fees: [],
      },
      quote,
      orderItems,
      orderAmount: 2937,
      currency: "USD",
      amount: 1000,
      entries: [{ amount: 1000, status: "recorded", components: previous }],
    }),
  ).toThrow("Selected item quantity exceeds its remaining refundable quantity.");
  expect(() =>
    resolveOrderRefundComponents({
      selection: {
        items: [{ variantId: "taxed-product", quantity: 0 }],
        shipping: false,
        fees: [],
      },
      quote,
      orderItems,
      orderAmount: 2937,
      currency: "USD",
      amount: 1,
      entries: [],
    }),
  ).toThrow();
  for (const quantity of [1.5, Number.MAX_SAFE_INTEGER + 1]) {
    expect(() =>
      resolveOrderRefundComponents({
        selection: {
          items: [{ variantId: "taxed-product", quantity }],
          shipping: false,
          fees: [],
        },
        quote,
        orderItems,
        orderAmount: 2937,
        currency: "USD",
        amount: 1000,
        entries: [],
      }),
    ).toThrow();
  }
});

it("splits an exclusive discounted multi-rate line using its saved tax ratios", () => {
  const discountedQuote = {
    currency: "USD",
    payableAmount: 3105,
    items: [{ variantId: "discounted-product", quantity: 3, lineSubtotal: 3000 }],
    coupon: {
      discount: 300,
      lineDiscounts: [{ variantId: "discounted-product", amount: 300 }],
    },
    adjustments: {
      discount: 300,
      tax: 405,
      taxBreakdown: {
        priceBasis: "exclusive" as const,
        lines: [
          {
            variantId: "discounted-product",
            amount: 2700,
            netAmount: 2700,
            taxes: [
              { rateId: 1, amount: 270 },
              { rateId: 2, amount: 135 },
            ],
            taxAmount: 405,
            grossAmount: 3105,
          },
        ],
        shipping: {
          amount: 0,
          netAmount: 0,
          taxes: [],
          taxAmount: 0,
          grossAmount: 0,
        },
        taxAmount: 405,
      },
    },
  };
  const components = resolveOrderRefundComponents({
    selection: {
      items: [{ variantId: "discounted-product", quantity: 1 }],
      shipping: false,
      fees: [],
    },
    quote: discountedQuote,
    orderItems: [{ variantId: "discounted-product", quantity: 3, unitAmount: 1000 }],
    orderAmount: 3105,
    currency: "USD",
    amount: 1035,
    entries: [],
  });

  expect(components.items[0]).toEqual({
    variantId: "discounted-product",
    quantity: 1,
    amount: 1035,
    taxAmount: 135,
    taxes: [
      { rateId: 1, amount: 90 },
      { rateId: 2, amount: 45 },
    ],
  });
});

it("allocates partial shipping and fees from saved balances and closes remaining tax exactly", () => {
  const base = { quote, orderItems, orderAmount: 2937, currency: "USD" };
  const first = resolveOrderRefundComponents({
    ...base,
    selection: {
      items: [],
      shipping: true,
      shippingAmount: 109,
      fees: ["service-fee"],
      feeAmounts: [{ id: "service-fee", amount: 55 }],
    },
    amount: 164,
    entries: [],
  });
  expect(first).toEqual({
    items: [],
    shipping: { amount: 109, taxAmount: 9, taxes: [{ rateId: 1, amount: 9 }] },
    fees: [{ id: "service-fee", amount: 55, taxAmount: 5, taxes: [{ rateId: 1, amount: 5 }] }],
  });
  const entries = [{ amount: 164, status: "recorded" as const, components: first }];
  const final = resolveOrderRefundComponents({
    ...base,
    selection: { items: [], shipping: true, fees: ["service-fee"] },
    amount: 273,
    entries,
  });
  expect(final).toEqual({
    items: [],
    shipping: { amount: 218, taxAmount: 18, taxes: [{ rateId: 1, amount: 18 }] },
    fees: [{ id: "service-fee", amount: 55, taxAmount: 5, taxes: [{ rateId: 1, amount: 5 }] }],
  });
  expect(() =>
    resolveOrderRefundComponents({
      ...base,
      selection: { items: [], shipping: true, shippingAmount: 219, fees: [] },
      amount: 219,
      entries,
    }),
  ).toThrow("remaining refundable component");
});

it("rejects invalid or unrelated component amounts and client tax fields", () => {
  const base = { quote, orderItems, orderAmount: 2937, currency: "USD", amount: 10, entries: [] };
  for (const selection of [
    { items: [], shipping: false, shippingAmount: 10, fees: ["service-fee"] },
    { items: [], shipping: true, shippingAmount: 0, fees: [] },
    { items: [], shipping: true, shippingAmount: 1.5, fees: [] },
    { items: [], shipping: true, fees: [], feeAmounts: [{ id: "other", amount: 10 }] },
    {
      items: [],
      shipping: false,
      fees: ["service-fee"],
      feeAmounts: [
        { id: "service-fee", amount: 5 },
        { id: "service-fee", amount: 5 },
      ],
    },
    { items: [], shipping: true, shippingAmount: 10, fees: [], taxAmount: 1 },
  ]) {
    expect(() => resolveOrderRefundComponents({ ...base, selection })).toThrow();
  }
});

it("allocates multiple tax buckets deterministically without exceeding remaining tax", () => {
  const multi = structuredClone(quote);
  multi.adjustments.taxBreakdown.shipping.taxes = [
    { rateId: 1, amount: 14 },
    { rateId: 2, amount: 13 },
  ];
  const base = { quote: multi, orderItems, orderAmount: 2937, currency: "USD" };
  const first = resolveOrderRefundComponents({
    ...base,
    selection: { items: [], shipping: true, shippingAmount: 100, fees: [] },
    amount: 100,
    entries: [],
  });
  expect(first.shipping).toEqual({
    amount: 100,
    taxAmount: 8,
    taxes: [
      { rateId: 1, amount: 4 },
      { rateId: 2, amount: 4 },
    ],
  });
  const last = resolveOrderRefundComponents({
    ...base,
    selection: { items: [], shipping: true, fees: [] },
    amount: 227,
    entries: [{ amount: 100, status: "provider_pending", components: first }],
  });
  expect(last.shipping).toEqual({
    amount: 227,
    taxAmount: 19,
    taxes: [
      { rateId: 1, amount: 10 },
      { rateId: 2, amount: 9 },
    ],
  });
});

it("binds partial component amounts to the refund request digest", () => {
  const base = {
    orderId: "order",
    requestId: "83da0f3a-b908-4eb0-82d4-b9aaf6c2ae5a",
    actor: "staff",
    amount: 100,
  };
  const selection = {
    items: [],
    shipping: true,
    shippingAmount: 50,
    fees: ["a", "b"],
    feeAmounts: [
      { id: "a", amount: 20 },
      { id: "b", amount: 30 },
    ],
  };
  const digest = orderRefundDigest({ ...base, components: selection });
  expect(
    orderRefundDigest({
      ...base,
      components: {
        ...selection,
        fees: ["b", "a"],
        feeAmounts: [...selection.feeAmounts].reverse(),
      },
    }),
  ).toBe(digest);
  expect(orderRefundDigest({ ...base, components: { ...selection, shippingAmount: 51 } })).not.toBe(
    digest,
  );
  expect(
    orderRefundDigest({
      ...base,
      components: {
        ...selection,
        feeAmounts: [
          { id: "a", amount: 21 },
          { id: "b", amount: 29 },
        ],
      },
    }),
  ).not.toBe(digest);
});
