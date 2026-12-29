import { expect, it } from "vite-plus/test";
import { exportAddOnFields, importAddOnFields, mergeAddOnFields } from "../src/interchange.ts";

const fields = [
  {
    key: "wrap",
    label: "Gift wrap",
    type: "choice",
    defaultOption: "box",
    options: [{ key: "box", label: "Box", price: { mode: "flat", amount: 500, currency: "USD" } }],
  },
  { key: "message", label: "Message", type: "text", format: "long" },
];

it("round trips validated fields without transferring store targeting or identity", () => {
  const exported = exportAddOnFields(fields);
  const envelope = JSON.parse(exported);
  expect(Object.keys(envelope)).toEqual(["format", "version", "fields"]);
  expect(importAddOnFields(exported)).toMatchObject(fields);
  expect(exportAddOnFields(importAddOnFields(exported))).toBe(exported);
});

it("rejects malformed, future, oversized and invalid definitions", () => {
  const valid = JSON.parse(exportAddOnFields(fields));
  for (const value of [
    "{",
    JSON.stringify({ ...valid, version: 2 }),
    JSON.stringify({ ...valid, productId: "source-product" }),
    JSON.stringify({ ...valid, fields: [{ ...fields[0], defaultOption: "missing" }] }),
    JSON.stringify({ ...valid, fields: [fields[0], fields[0]] }),
    " ".repeat(256_001),
  ]) {
    expect(() => importAddOnFields(value)).toThrow();
  }
});

it("appends only nonconflicting fields and replaces only on explicit request", () => {
  const first = [fields[0]];
  const second = [fields[1]];
  expect(mergeAddOnFields([], first, "append")).toMatchObject(first);
  expect(mergeAddOnFields(first, second, "append")).toMatchObject(fields);
  expect(() => mergeAddOnFields(first, first, "append")).toThrow();
  expect(mergeAddOnFields(first, second, "replace")).toMatchObject(second);
  expect(() => mergeAddOnFields("invalid draft", second, "append")).toThrow();
});
