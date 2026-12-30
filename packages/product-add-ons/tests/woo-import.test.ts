import { expect, it } from "vite-plus/test";
import { importWooAddOnFields } from "../src/woo-import.ts";
import { exportAddOnFields, importAddOnFields } from "../src/interchange.ts";

it("converts documented WooCommerce REST fields and prices into the transfer format", () => {
  const fields = importWooAddOnFields(
    [
      {
        id: 12,
        name: "Matching pin",
        type: "multiple_choice",
        position: 2,
        title_format: "label",
        default: "0",
        display: "radiobutton",
        options: [
          { label: "Silver", price: "30", price_type: "flat_fee", visibility: true },
          { label: "Gold", price: "2.50", price_type: "percentage_based", visibility: true },
        ],
      },
      {
        id: 11,
        name: "Engraving",
        type: "custom_text",
        position: 1,
        required: true,
        description: "Add an engraving",
        max: 10,
        price: "1.25",
        price_type: "quantity_based",
        restrictions_type: "only_letters",
      },
      { id: 13, name: "Details", type: "heading", position: 3 },
      { id: 14, name: "Quantity", type: "input_multiplier", min: 1, max: 5, default: "2" },
      {
        id: 15,
        name: "Contribution",
        type: "custom_price",
        min: "1.25",
        max: "20.00",
        default: "2.00",
      },
      { id: 16, name: "Date", type: "datepicker", price: "0" },
      {
        id: 17,
        name: "Extras",
        type: "checkbox",
        default: "1",
        options: [{ label: "A" }, { label: "B", price: "-1", price_type: "flat_fee" }],
      },
      { id: 18, name: "Message", type: "custom_textarea", max: 100 },
    ],
    { currency: "USD" },
  );
  expect(fields[0]).toMatchObject({
    key: "woo-11",
    type: "text",
    restriction: "letters",
    maxLength: 10,
    price: { mode: "quantity", amount: 125, currency: "USD" },
  });
  expect(fields[1]).toMatchObject({
    type: "choice",
    display: "radio",
    defaultOption: "option-1",
    options: [
      { price: { mode: "flat", amount: 3000 } },
      { price: { mode: "percentage", amount: 250 } },
    ],
  });
  expect(fields).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ type: "quantity", defaultQuantity: 2, min: 1, max: 5 }),
      expect.objectContaining({
        type: "customer-price",
        minAmount: 125,
        maxAmount: 2000,
        defaultAmount: 200,
      }),
      expect.objectContaining({ type: "checkbox", defaultOptions: ["option-2"] }),
      expect.objectContaining({ type: "text", format: "long" }),
      expect.objectContaining({ type: "date" }),
      expect.objectContaining({ type: "heading" }),
    ]),
  );
  expect(importAddOnFields(exportAddOnFields(fields))).toEqual(fields);
});

it("rejects ambiguous or unsupported mappings before changing any fields", () => {
  for (const field of [
    { name: "Text", type: "custom_text", min: 2 },
    { name: "Text", type: "custom_text", price: "1.001", price_type: "flat_fee" },
    { name: "Text", type: "custom_text", price: "5", price_type: "flat_fee", adjust_price: false },
    { name: "Choice", type: "multiple_choice", default: "3", options: [{ label: "A" }] },
    {
      name: "Choice",
      type: "multiple_choice",
      display: "images",
      options: [{ label: "A", image: 42 }],
    },
    { name: "Upload", type: "file_upload" },
    { name: "Date", type: "datepicker", min: 1 },
    { name: "Custom price", type: "custom_price", max: 0 },
    { name: "Unknown", type: "unknown" },
  ]) {
    expect(() => importWooAddOnFields([field], { currency: "USD" })).toThrow();
  }
  expect(() =>
    importWooAddOnFields(
      [
        { id: 1, name: "A", type: "heading" },
        { id: 1, name: "B", type: "heading" },
      ],
      { currency: "USD" },
    ),
  ).toThrow();
  expect(() => importWooAddOnFields([{ name: "A", type: "heading" }], { currency: "" })).toThrow();
});

it("requires explicit destination media and upload policies", () => {
  const fields = importWooAddOnFields(
    [
      {
        id: 1,
        name: "Picture",
        type: "multiple_choice",
        display: "images",
        options: [{ label: "Photo", image: 42 }],
      },
      { id: 2, name: "Upload", type: "file_upload" },
    ],
    {
      currency: "USD",
      images: { "42": "/api/media/destination" },
      uploadPolicy: { maxBytes: 1024, mimeTypes: ["image/png"] },
    },
  );
  expect(fields[0]).toMatchObject({
    type: "choice",
    options: [{ image: "/api/media/destination" }],
  });
  expect(fields[1]).toMatchObject({ type: "file", maxBytes: 1024, mimeTypes: ["image/png"] });
});
