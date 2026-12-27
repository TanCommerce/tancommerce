import { commitDocument, getAs, publicContext } from "@tanstack/cms-core/server";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { expect, it, vi } from "vite-plus/test";
import { getCheckoutQuote } from "../src/checkout-quote.ts";
import {
  loadStoreDimensionUnit,
  resolveProductDimensions,
  STORE_DIMENSION_UNIT_SETTING_ID,
  storeDimensionUnitFromRecord,
} from "../src/shipping-dimensions.ts";
import {
  op,
  origin,
  owner,
  setItem,
  staff,
  viewer,
  variant,
  writeVariant,
} from "./checkout-fixture.ts";

it("inherits variation dimensions per field and rejects invalid saved values", async () => {
  expect(
    resolveProductDimensions(
      { length: "12", width: "4.5", height: "3" },
      { length: "", width: "7", height: "0" },
    ),
  ).toEqual({ length: 12, width: 7, height: 3 });
  expect(resolveProductDimensions({}, {})).toEqual({});
  expect(() => resolveProductDimensions({ length: "NaN" }, {})).toThrow();
  expect(() => resolveProductDimensions({}, { width: -1 })).toThrow();
  expect(await loadStoreDimensionUnit()).toBe("cm");
  expect(() =>
    storeDimensionUnitFromRecord({
      doc: { key: "dimension_unit", valueJson: "ft", published: false },
      deletedAt: null,
    }),
  ).toThrow();
  const unavailable: Pick<StorageOps, "getDocument"> = {
    async getDocument() {
      throw new Error("unavailable");
    },
  };
  await expect(loadStoreDimensionUnit(unavailable)).rejects.toMatchObject({
    details: { reason: "STORE_DIMENSION_UNIT_UNAVAILABLE" },
  });
});

it("passes private server-resolved dimensions to shipping without exposing them to shoppers", async () => {
  await commitDocument("product", "mug", {
    title: "Mug",
    length: "12",
    width: "4.5",
    height: "3",
    published: true,
  });
  await writeVariant("sand");
  await commitDocument("product_variant", "sand", {
    ...variant,
    sku: "SAND",
    width: "7",
    published: true,
  });
  await commitDocument("store_settings", STORE_DIMENSION_UNIT_SETTING_ID, {
    key: "dimension_unit",
    valueJson: "in",
    published: false,
  });
  expect(
    (
      await op("tancommerceSetCartItem", {
        token: owner,
        method: "POST",
        input: { variantId: "sand", quantity: 1, dimensions: { length: 999 } },
      })
    ).status,
  ).toBe(400);
  expect((await setItem(owner, "sand", 1)).status).toBe(200);
  const resolveAdjustments = vi.fn(async () => ({ shipping: 0, discount: 0, tax: 0 }));
  const quote = await getCheckoutQuote("tancommerce", "shopper:first", {
    request: new Request(origin),
    resolveAdjustments,
  });
  expect(resolveAdjustments).toHaveBeenCalledWith(
    expect.objectContaining({
      items: expect.arrayContaining([
        expect.objectContaining({
          variantId: "sand",
          dimensions: { length: 12, width: 7, height: 3 },
          dimensionUnit: "in",
        }),
      ]),
    }),
  );
  expect(JSON.stringify(quote)).not.toContain('"dimensions"');
  const publicProduct = await getAs(publicContext(), {
    collection: "product",
    id: "mug",
    populate: false,
  }).catch(() => null);
  expect(publicProduct?.doc.length).toBeUndefined();
  await commitDocument("store_settings", STORE_DIMENSION_UNIT_SETTING_ID, {
    key: "dimension_unit",
    valueJson: "cm",
    published: false,
  });
  const updated = await getCheckoutQuote("tancommerce", "shopper:first", {
    request: new Request(origin),
    resolveAdjustments,
  });
  expect(updated.version).not.toBe(quote.version);
});

const save = (token: string, unit: string, expectedVersion = "0") =>
  op("tancommerceSaveDimensionUnitSettings", {
    token,
    method: "POST",
    input: { unit, expectedVersion },
  });
it("restricts unit changes to staff and rejects invalid or stale settings", async () => {
  expect((await op("tancommerceGetDimensionUnitSettings", { token: viewer })).status).toBe(403);
  expect((await save(viewer, "in")).status).toBe(403);
  expect((await save(staff, "ft")).status).toBe(400);
  expect((await save(staff, "in")).status).toBe(200);
  expect(await loadStoreDimensionUnit()).toBe("in");
  expect((await save(staff, "cm")).status).toBe(409);
  await expect(
    commitDocument("product", "invalid", {
      title: "Invalid",
      length: "-1",
      published: true,
    }),
  ).rejects.toThrow();
});
