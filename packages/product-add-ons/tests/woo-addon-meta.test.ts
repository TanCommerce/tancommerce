import { expect, it } from "vite-plus/test";
import { importWooAddOnMeta } from "../src/woo-addon-meta.ts";
import { importWooAddOnFields } from "../src/woo-import.ts";

it("converts decoded JSON and PHP array CSV cells using the same field rules", () => {
  const source = [{ name: "Café", type: "heading", required: true }];
  const php =
    'a:1:{i:0;a:3:{s:4:"name";s:5:"Café";s:4:"type";s:7:"heading";s:8:"required";s:1:"1";}}';
  const expected = importWooAddOnFields(source, { currency: "USD" });
  expect(importWooAddOnMeta(JSON.stringify(source), { currency: "USD" })).toEqual(expected);
  expect(importWooAddOnMeta(php, { currency: "USD" })).toEqual(expected);
});

it("rejects malformed, unsafe and unsupported metadata before conversion", () => {
  for (const cell of [
    'a:1:{i:0;O:8:"stdClass":0:{}}',
    "a:1:{i:0;R:1;}",
    'a:1:{i:0;s:4:"Café";}',
    'a:2:{i:0;s:1:"a";i:0;s:1:"b";}',
    'a:1:{s:9:"__proto__";N;}',
    "a:999999999:{",
    "a:0:{}trailing",
    'a:1:{i:0;a:1:{s:7:"unknown";s:1:"x";}}',
    "x".repeat(1_048_577),
  ]) {
    expect(() => importWooAddOnMeta(cell, { currency: "USD" })).toThrow();
  }
});
