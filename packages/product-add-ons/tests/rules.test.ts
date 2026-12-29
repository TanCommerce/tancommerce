import { expect, it } from "vite-plus/test";
import { addOnGroupSchema, applicableAddOnGroups, resolveAddOns } from "../src/rules.ts";

const global = addOnGroupSchema.parse({
  id: "global",
  name: "Global",
  scope: "global",
  enabled: true,
  fields: [
    {
      key: "wrap",
      label: "Wrap",
      type: "choice",
      required: true,
      options: [
        { key: "box", label: "Box", price: { mode: "flat", amount: 500, currency: "USD" } },
        { key: "old", label: "Old", hidden: true },
      ],
    },
    {
      key: "extras",
      label: "Extras",
      type: "checkbox",
      options: [
        { key: "card", label: "Card", price: { mode: "quantity", amount: 100, currency: "USD" } },
        {
          key: "sale",
          label: "Discount",
          price: { mode: "percentage", amount: -500, currency: "USD" },
        },
      ],
    },
    { key: "engrave", label: "Engraving", type: "text", maxLength: 8 },
  ],
});
const line = { unitAmount: 1000, quantity: 2, currency: "USD" };
const wrap = { groupId: "global", fieldKey: "wrap", value: "box" };
const textSelection = (fieldKey: string, value: string) => ({ groupId: "text", fieldKey, value });

it("calculates flat, per-quantity and percentage adjustments using server prices", () => {
  expect(
    resolveAddOns(
      [global],
      [
        wrap,
        { groupId: "global", fieldKey: "extras", value: ["card", "sale"] },
        { groupId: "global", fieldKey: "engrave", value: " Alice " },
      ],
      line,
    ),
  ).toMatchObject({
    adjustment: 600,
    lineTotal: 2600,
    selections: [{ value: "box" }, { value: ["card", "sale"] }, { value: "Alice" }],
  });
});

it("rejects missing, duplicate, hidden, unknown and malformed selections", () => {
  for (const input of [
    [],
    [wrap, wrap],
    [{ ...wrap, value: "old" }],
    [{ ...wrap, value: "missing" }],
    [{ ...wrap, value: ["box"] }],
    [wrap, { groupId: "global", fieldKey: "unknown", value: "x" }],
    [wrap, { groupId: "global", fieldKey: "engrave", value: "too long a text" }],
    [wrap, { groupId: "global", fieldKey: "extras", value: ["card", "card"] }],
  ]) {
    expect(() => resolveAddOns([global], input, line)).toThrow();
  }
  expect(() => resolveAddOns([global], [wrap], { ...line, currency: "EUR" })).toThrow();
  expect(() =>
    resolveAddOns([global], [wrap], { ...line, quantity: Number.MAX_SAFE_INTEGER }),
  ).toThrow();
});

it("targets global groups by category and honors product exclusions", () => {
  const category = { ...global, id: "category", categoryIds: ["books"], position: 1 };
  const product = addOnGroupSchema.parse({
    ...global,
    id: "product",
    scope: "product",
    productId: "mug",
    excludeGlobal: true,
  });
  expect(
    applicableAddOnGroups([global, category], "mug", ["books"]).map((group) => group.id),
  ).toEqual(["global", "category"]);
  expect(
    applicableAddOnGroups([global, category, product], "mug", ["books"]).map((group) => group.id),
  ).toEqual(["product"]);
  expect(applicableAddOnGroups([global, category], "other", []).map((group) => group.id)).toEqual([
    "global",
  ]);
  expect(() => applicableAddOnGroups([product, { ...product, id: "other" }], "mug", [])).toThrow();
});

it("rejects conflicting merchant definitions", () => {
  expect(addOnGroupSchema.safeParse({ ...global, productId: "mug" }).success).toBe(false);
  expect(
    addOnGroupSchema.safeParse({ ...global, fields: [global.fields[0], global.fields[0]] }).success,
  ).toBe(false);
});

it("validates default options without silently selecting or charging them on the server", () => {
  const fields = [
    {
      key: "wrap",
      label: "Wrap",
      type: "choice",
      display: "radio",
      required: true,
      defaultOption: "box",
      options: global.fields[0].type === "choice" ? global.fields[0].options : [],
    },
    {
      key: "extras",
      label: "Extras",
      type: "checkbox",
      defaultOptions: ["card"],
      options: [
        { key: "card", label: "Card" },
        { key: "old", label: "Old", hidden: true },
      ],
    },
  ];
  const group = addOnGroupSchema.parse({ ...global, fields });
  expect(() => resolveAddOns([group], [], line)).toThrow();
  expect(resolveAddOns([group], [wrap], line).adjustment).toBe(500);
  for (const invalid of [
    [{ ...fields[0], defaultOption: "old" }],
    [{ ...fields[0], defaultOption: "missing" }],
    [{ ...fields[1], defaultOptions: ["card", "card"] }],
    [{ ...fields[1], defaultOptions: ["old"] }],
  ]) {
    expect(addOnGroupSchema.safeParse({ ...global, fields: invalid }).success).toBe(false);
  }
});

it("requires canonical CMS media references for visible image choices", () => {
  const field = {
    key: "design",
    label: "Design",
    type: "choice",
    display: "images",
    options: [{ key: "blue", label: "Blue", image: "/api/media/blue_1" }],
  };
  const group = addOnGroupSchema.parse({ ...global, fields: [field] });
  expect(
    resolveAddOns([group], [{ groupId: "global", fieldKey: "design", value: "blue" }], line)
      .adjustment,
  ).toBe(0);
  for (const image of [
    "https://example.com/blue.png",
    "/api/media/../secret",
    "",
    "/api/media/blue?x=1",
  ]) {
    expect(
      addOnGroupSchema.safeParse({
        ...global,
        fields: [{ ...field, options: [{ key: "blue", label: "Blue", image }] }],
      }).success,
    ).toBe(false);
  }
  expect(
    addOnGroupSchema.safeParse({
      ...global,
      fields: [{ ...field, options: [{ key: "blue", label: "Blue" }] }],
    }).success,
  ).toBe(false);
});

it("validates plain-text presentation settings independently of pricing", () => {
  const field = {
    key: "message",
    label: "Message",
    type: "text",
    titleStyle: "hidden",
    description: "Enter a gift message.",
    price: { mode: "flat", amount: 100, currency: "USD" },
  };
  const group = addOnGroupSchema.parse({ ...global, fields: [field] });
  expect(
    resolveAddOns([group], [{ groupId: "global", fieldKey: "message", value: "Hi" }], line)
      .adjustment,
  ).toBe(100);
  for (const invalid of [
    { ...field, titleStyle: "html" },
    { ...field, description: "x".repeat(1001) },
  ]) {
    expect(addOnGroupSchema.safeParse({ ...global, fields: [invalid] }).success).toBe(false);
  }
});

it("validates text restrictions and multiline input on the server", () => {
  const group = addOnGroupSchema.parse({
    id: "text",
    name: "Personalization",
    scope: "global",
    fields: [
      { key: "letters", label: "Name", type: "text", restriction: "letters" },
      { key: "numbers", label: "Number", type: "text", restriction: "numbers" },
      { key: "alpha", label: "Code", type: "text", restriction: "alphanumeric" },
      { key: "email", label: "Email", type: "text", restriction: "email" },
      { key: "long", label: "Message", type: "text", format: "long", maxLength: 30 },
    ],
  });
  expect(
    resolveAddOns(
      [group],
      [
        textSelection("letters", "Zoë"),
        textSelection("numbers", "123"),
        textSelection("alpha", "A12"),
        textSelection("email", "a@example.com"),
        textSelection("long", "First line\nSecond line"),
      ],
      line,
    ).selections,
  ).toHaveLength(5);
  for (const input of [
    textSelection("letters", "A1"),
    textSelection("numbers", "1.5"),
    textSelection("alpha", "A B"),
    textSelection("email", "invalid"),
    textSelection("letters", "A\nB"),
    textSelection("long", "x".repeat(31)),
    textSelection("long", "bad\u0000text"),
  ]) {
    expect(() => resolveAddOns([group], [input], line)).toThrow();
  }
});

it("validates date selections and prices while keeping headings non-selectable", () => {
  const group = addOnGroupSchema.parse({
    id: "dates",
    name: "Delivery options",
    scope: "global",
    enabled: true,
    fields: [
      { key: "section", label: "Delivery", type: "heading" },
      {
        key: "date",
        label: "Gift date",
        type: "date",
        required: true,
        minDate: "2028-02-01",
        maxDate: "2028-02-29",
        price: { mode: "quantity", amount: 125, currency: "USD" },
      },
    ],
  });
  const selection = { groupId: "dates", fieldKey: "date", value: "2028-02-29" };
  expect(resolveAddOns([group], [selection], line)).toMatchObject({ adjustment: 250 });
  for (const value of ["2027-02-29", "2028-01-31", "2028-03-01", "not-a-date"]) {
    expect(() => resolveAddOns([group], [{ ...selection, value }], line)).toThrow();
  }
  expect(() => resolveAddOns([group], [], line)).toThrow();
  expect(() =>
    resolveAddOns(
      [group],
      [selection, { groupId: "dates", fieldKey: "section", value: "x" }],
      line,
    ),
  ).toThrow();
  expect(
    addOnGroupSchema.safeParse({
      ...group,
      fields: [
        { key: "date", label: "Date", type: "date", minDate: "2028-03-01", maxDate: "2028-02-01" },
      ],
    }).success,
  ).toBe(false);
});

it("validates custom quantities and applies the configured product-line price rule", () => {
  const group = addOnGroupSchema.parse({
    id: "extras",
    name: "Extras",
    scope: "global",
    enabled: true,
    fields: [
      {
        key: "units",
        label: "Extra quantity",
        type: "quantity",
        required: true,
        min: 2,
        max: 5,
        price: { mode: "quantity", amount: 100, currency: "USD" },
      },
    ],
  });
  const selection = { groupId: "extras", fieldKey: "units", value: "3" };
  expect(resolveAddOns([group], [selection], line)).toMatchObject({
    adjustment: 200,
    selections: [{ value: "3" }],
  });
  for (const value of ["0", "1", "6", "2.5", "03", "-2", "1e3"]) {
    expect(() => resolveAddOns([group], [{ ...selection, value }], line)).toThrow();
  }
  expect(() => resolveAddOns([group], [], line)).toThrow();
  expect(
    addOnGroupSchema.safeParse({
      ...group,
      fields: [{ key: "units", label: "Units", type: "quantity", min: 5, max: 2 }],
    }).success,
  ).toBe(false);
});

it("accepts customer contributions only within merchant currency and minor-unit bounds", () => {
  const group = addOnGroupSchema.parse({
    id: "donation",
    name: "Contribution",
    scope: "global",
    enabled: true,
    fields: [
      {
        key: "amount",
        label: "Contribution",
        type: "customer-price",
        required: true,
        currency: "USD",
        minAmount: 100,
        maxAmount: 500,
      },
    ],
  });
  const selection = { groupId: "donation", fieldKey: "amount", value: "3.25" };
  expect(resolveAddOns([group], [selection], line)).toMatchObject({ adjustment: 325 });
  expect(resolveAddOns([group], [{ ...selection, value: "1" }], line).adjustment).toBe(100);
  expect(resolveAddOns([group], [{ ...selection, value: "5.00" }], line).adjustment).toBe(500);
  for (const value of ["0.99", "5.01", "-1", "3.251", "1e2", "999999999999999999999999999999999"]) {
    expect(() => resolveAddOns([group], [{ ...selection, value }], line)).toThrow();
  }
  expect(() => resolveAddOns([group], [selection], { ...line, currency: "EUR" })).toThrow();
  expect(
    addOnGroupSchema.safeParse({
      ...group,
      fields: [
        {
          key: "amount",
          label: "Contribution",
          type: "customer-price",
          currency: "USD",
          minAmount: 500,
          maxAmount: 100,
        },
      ],
    }).success,
  ).toBe(false);
});

it("uses the currency minor-unit scale for customer contributions", () => {
  for (const [currency, value, expected] of [
    ["JPY", "12", 12],
    ["KWD", "1.234", 1234],
  ] as const) {
    const group = addOnGroupSchema.parse({
      id: "group",
      name: "Contribution",
      scope: "global",
      enabled: true,
      fields: [
        { key: "amount", label: "Contribution", type: "customer-price", currency, maxAmount: 5000 },
      ],
    });
    expect(
      resolveAddOns([group], [{ groupId: "group", fieldKey: "amount", value }], {
        ...line,
        currency,
      }).adjustment,
    ).toBe(expected);
  }
});

it("describes only validated historical add-on selections", async () => {
  const { describeProductAddOnOrderLine } = await import("../src/rules.ts");
  expect(describeProductAddOnOrderLine({ secret: "private" })).toEqual([]);
  expect(
    describeProductAddOnOrderLine({
      "product-add-ons": [{ groupId: "g", fieldKey: "extras", value: ["card", "sale"] }],
      secret: "private",
    }),
  ).toEqual([{ label: "extras", value: "card, sale" }]);
  expect(
    describeProductAddOnOrderLine({
      "product-add-ons": [{ groupId: "g", fieldKey: "x", value: { secret: true } }],
    }),
  ).toEqual([{ label: "Product add-ons", value: "Details unavailable" }]);
});

it("snapshots merchant labels and discards caller-supplied labels during repricing", async () => {
  const { describeProductAddOnOrderLine, readAddOnPricingSelections, snapshotAddOnSelections } =
    await import("../src/rules.ts");
  const priced = resolveAddOns(
    [global],
    [
      wrap,
      {
        groupId: "global",
        fieldKey: "extras",
        value: ["card", "sale"],
      },
    ],
    line,
  );
  const snapshot = snapshotAddOnSelections([global], priced.selections);
  expect(describeProductAddOnOrderLine({ "product-add-ons": snapshot })).toEqual([
    { label: "Wrap", value: "Box" },
    { label: "Extras", value: "Card, Discount" },
  ]);
  const forged = snapshot.map((entry) => ({ ...entry, label: "Forged", displayValue: "Free" }));
  const repriced = resolveAddOns([global], readAddOnPricingSelections(forged), line);
  expect(snapshotAddOnSelections([global], repriced.selections)).toEqual(snapshot);
  expect(describeProductAddOnOrderLine({ "product-add-ons": [wrap] })).toEqual([
    { label: "wrap", value: "box" },
  ]);
});

it("validates prefilled quantities and prices without applying omitted selections", () => {
  const group = {
    id: "defaults",
    name: "Defaults",
    scope: "global",
    enabled: true,
    fields: [
      { key: "count", label: "Count", type: "quantity", min: 2, max: 5, defaultQuantity: 3 },
      {
        key: "price",
        label: "Price",
        type: "customer-price",
        currency: "USD",
        minAmount: 100,
        maxAmount: 500,
        defaultAmount: 325,
      },
    ],
  };
  const parsed = addOnGroupSchema.parse(group);
  expect(resolveAddOns([parsed], [], line).adjustment).toBe(0);
  expect(
    addOnGroupSchema.safeParse({
      ...group,
      fields: [{ ...group.fields[0], defaultQuantity: 6 }],
    }).success,
  ).toBe(false);
  expect(
    addOnGroupSchema.safeParse({
      ...group,
      fields: [{ ...group.fields[1], defaultAmount: 99 }],
    }).success,
  ).toBe(false);
});

it("captures server-derived add-on prices for independently enabled display surfaces", async () => {
  const { describeProductAddOnOrderLine, readAddOnPricingSelections, snapshotAddOnSelections } =
    await import("../src/rules.ts");
  const priced = resolveAddOns([global], [wrap], line);
  const snapshot = snapshotAddOnSelections([global], priced.selections, {
    line,
    cart: true,
    order: false,
  });
  expect(snapshot[0]?.priceDisplay).toMatchObject({
    amount: 500,
    currency: "USD",
    cart: true,
    order: false,
  });
  expect(describeProductAddOnOrderLine({ "product-add-ons": snapshot })).toEqual([
    { label: "Wrap", value: "Box" },
  ]);
  const forged = snapshot.map((entry) => ({
    ...entry,
    priceDisplay: { amount: -9999, currency: "EUR", cart: true, order: true },
  }));
  const repriced = resolveAddOns([global], readAddOnPricingSelections(forged), line);
  const orderSnapshot = snapshotAddOnSelections([global], repriced.selections, {
    line,
    cart: false,
    order: true,
  });
  expect(describeProductAddOnOrderLine({ "product-add-ons": orderSnapshot })).toEqual([
    { label: "Wrap", value: "Box ($5.00)" },
  ]);
  expect(priced.adjustment).toBe(500);
  expect(snapshotAddOnSelections([global], priced.selections)[0]?.priceDisplay).toBeUndefined();
});

it("formats discounts and currencies with different minor-unit scales", async () => {
  const { formatAddOnDisplayPrice } = await import("../src/price-display.ts");
  const price = { cart: true, order: true };
  expect(formatAddOnDisplayPrice({ ...price, amount: -5, currency: "USD" })).toBe("-$0.05");
  expect(formatAddOnDisplayPrice({ ...price, amount: 123, currency: "JPY" })).toBe("¥123");
  expect(formatAddOnDisplayPrice({ ...price, amount: 1234, currency: "KWD" })).toContain("1.234");
  expect(
    formatAddOnDisplayPrice({ ...price, amount: Number.MAX_SAFE_INTEGER, currency: "USD" }),
  ).toBe("$90,071,992,547,409.91");
});
