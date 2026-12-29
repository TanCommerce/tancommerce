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
