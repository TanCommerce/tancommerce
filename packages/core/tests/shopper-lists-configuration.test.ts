import { expect, it } from "vite-plus/test";
import { createCartOps } from "../src/cart.ts";

const names = (options: Parameters<typeof createCartOps>[4]) =>
  createCartOps("store", () => "shopper", true, undefined, options).map(({ name }) => name);

it("registers shopper list operations only when enabled independently of Save for Later", () => {
  const listOperations = [
    "tancommerceGetMyProductLists",
    "tancommerceSaveMyProductList",
    "tancommerceAddSavedSelectionsToCart",
    "tancommerceRenameMyProductList",
    "tancommerceDeleteMyProductList",
  ];
  for (const options of [undefined, { saveForLater: true }]) {
    expect(names(options).filter((name) => listOperations.includes(name))).toEqual([]);
  }
  expect(names({ shopperLists: true })).toEqual(expect.arrayContaining(listOperations));
  expect(names({ shopperLists: true })).not.toContain("tancommerceSaveCartItemForLater");
});
