import assert from "node:assert/strict";
import { test } from "node:test";
import { productShippingClass, shippingClassMappings } from "./migration-shipping-class.mjs";

void test("requires exact reviewed source identity and preserves an empty class", () => {
  const mappings = shippingClassMappings({
    shippingClassMappings: [{ sourceId: 8, sourceSlug: "bulky", targetName: "Large parcel" }],
  });
  assert.equal(
    productShippingClass({ shipping_class_id: 8, shipping_class: "bulky" }, mappings),
    "Large parcel",
  );
  assert.equal(productShippingClass({ shipping_class_id: 0, shipping_class: "" }, mappings), "");
  assert.equal(
    productShippingClass({ shipping_class_id: 8, shipping_class: "other" }, mappings),
    null,
  );
  assert.equal(
    productShippingClass({ shipping_class_id: 9, shipping_class: "bulky" }, mappings),
    null,
  );
  assert.equal(productShippingClass({ shipping_class_id: 8 }, mappings), null);
});

void test("rejects duplicate or unsafe target mappings", () => {
  const mapping = { sourceId: 8, sourceSlug: "bulky", targetName: "Large parcel" };
  assert.throws(() =>
    shippingClassMappings({
      shippingClassMappings: [
        mapping,
        { sourceId: 9, sourceSlug: "small", targetName: "large parcel" },
      ],
    }),
  );
  assert.throws(() =>
    shippingClassMappings({ shippingClassMappings: [{ ...mapping, targetName: "=formula" }] }),
  );
});
