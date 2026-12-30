import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeStore, commitDocument } from "@tanstack/cms-core/server";
import { productBundlesCms, productBundlesCheckout } from "@tancommerce/product-bundles";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import { addToCart, cmsCheckoutRequest } from "../src/checkout-host.ts";
import { createStorefrontCms } from "../src/checkout-server.ts";
import { loadStorefrontBundle } from "../src/bundle-storefront.server.ts";
import {
  bundleCartLine,
  editableBundleSelection,
  parseBundleForm,
} from "../src/bundle-storefront.ts";
import { ProductBundleAction } from "../src/product-bundle-action.tsx";

const origin = "https://bundle-store.example.test";
let directory: string | undefined;
afterEach(async () => {
  await closeStore();
  vi.unstubAllEnvs();
  if (directory) {
    await rm(directory, { recursive: true, force: true });
  }
});

function submit(form: FormData, cookie?: string) {
  return addToCart(
    new Request(origin + "/checkout/cart", {
      method: "POST",
      headers: { origin, ...(cookie ? { cookie } : null) },
      body: form,
    }),
  );
}

it("rejects malformed bundle forms and recognizes whole-bundle cart lines", () => {
  const form = new FormData();
  expect(parseBundleForm(form)).toBeUndefined();
  form.set("bundleMode", "add");
  form.set("bundleProductId", "gift");
  form.set("quantity", "2");
  form.set("bundleVariant:cup", "cup-v");
  form.set("bundleQuantity:cup", "1");
  expect(parseBundleForm(form)).toEqual({
    mode: "add",
    productId: "gift",
    quantity: 2,
    selection: [{ key: "cup", variantId: "cup-v", quantity: 1 }],
  });
  form.append("bundleQuantity:cup", "2");
  expect(parseBundleForm(form)).toBeNull();
  expect(bundleCartLine({ "product-bundles": { key: "$parent", quantity: 2 } })).toEqual({
    parent: true,
    quantity: 2,
  });
});

it("renders, adds, resizes and removes a bundle through the storefront", async () => {
  vi.stubEnv("TANCOMMERCE_SITE_ORIGIN", origin);
  vi.stubEnv("TANCOMMERCE_SHOPPER_SECRET", "testing-only-storefront-cookie-signing-key");
  vi.stubEnv("TANCOMMERCE_PRODUCT_BUNDLES", "true");
  directory = await mkdtemp(join(tmpdir(), "starter-bundles-"));
  createStorefrontCms({
    dataDir: directory,
    commercePlugins: [productBundlesCms()],
    cartBundles: productBundlesCheckout(),
  });
  for (const [id, productType] of [
    ["gift", "bundle"],
    ["cup", "simple"],
    ["secret", "simple"],
  ]) {
    await commitDocument("product", id, { title: id, productType, published: true });
    await commitDocument("product_variant", id + "-v", {
      product: id,
      sku: id,
      currency: "USD",
      priceCents: id === "cup" ? 1000 : 0,
      inventory: 10,
      published: true,
    });
  }
  await commitDocument("product_bundle", "gift-config", {
    title: "Gift",
    productId: "gift",
    layout: "tabular",
    cartEditing: true,
    currency: "USD",
    baseAmount: 0,
    components: [
      {
        key: "cup",
        productId: "cup",
        variantIds: ["cup-v"],
        min: 1,
        max: 1,
        defaultQuantity: 1,
        pricedIndividually: true,
        discountBps: 1000,
      },
      {
        key: "secret",
        productId: "secret",
        variantIds: ["secret-v"],
        min: 1,
        max: 1,
        defaultQuantity: 1,
        pricedIndividually: false,
        visible: false,
      },
    ],
  });
  const bundle = await loadStorefrontBundle("gift");
  expect(bundle?.layout).toBe("tabular");
  expect(bundle?.components.map(({ key }) => key)).toEqual(["cup"]);
  if (!bundle) {
    throw new Error("Bundle unavailable");
  }
  const markup = renderToStaticMarkup(<ProductBundleAction bundle={bundle} />);
  expect(markup).toContain("<table");
  expect(markup).toContain('scope="row"');
  expect(markup).toContain('name="bundleVariant:cup"');
  expect(markup).not.toContain("secret-v");
  const form = new FormData();
  form.set("bundleMode", "add");
  form.set("bundleProductId", "gift");
  form.set("quantity", "2");
  form.set("bundleVariant:cup", "cup-v");
  form.set("bundleQuantity:cup", "1");
  const added = await submit(form);
  expect(added.status).toBe(303);
  const cookie = added.headers.get("set-cookie")?.split(";")[0];
  if (!cookie) {
    throw new Error("Shopper cookie missing");
  }
  const request = () => new Request(origin, { headers: { cookie } });
  const cartResponse = await cmsCheckoutRequest(request(), "tancommerceGetCart", {});
  const cartBody: unknown = await cartResponse.json();
  const edit = editableBundleSelection(cartBody, "gift", "gift-v");
  expect(edit?.quantity).toBe(2);
  expect(editableBundleSelection(cartBody, "other", "gift-v")).toBeNull();
  if (!edit) {
    throw new Error("Editable bundle missing");
  }
  const editMarkup = renderToStaticMarkup(<ProductBundleAction bundle={bundle} edit={edit} />);
  expect(editMarkup).toContain("Update bundle in cart");
  expect(editMarkup).toContain('name="bundleMode" value="edit"');
  form.set("bundleMode", "edit");
  form.set("variantId", "gift-v");
  form.set("quantity", "1");
  expect((await submit(form, cookie)).status).toBe(303);
  form.set("quantity", "2");
  expect((await submit(form, cookie)).status).toBe(303);
  form.set("bundleMode", "add");
  const quote = async () => {
    const response = await cmsCheckoutRequest(request(), "tancommerceGetCheckoutQuote", {});
    return z
      .object({
        result: z.object({
          subtotal: z.int(),
          items: z.array(z.object({ variantId: z.string() })),
        }),
      })
      .parse(await response.json());
  };
  expect((await quote()).result).toMatchObject({
    subtotal: 1800,
    items: [{ variantId: "gift-v" }, { variantId: "cup-v" }],
  });
  const resize = new FormData();
  resize.set("bundleMode", "resize");
  resize.set("variantId", "gift-v");
  resize.set("quantity", "3");
  expect((await submit(resize, cookie)).status).toBe(303);
  expect((await quote()).result.subtotal).toBe(2700);
  const remove = new FormData();
  remove.set("bundleMode", "remove");
  remove.set("variantId", "gift-v");
  expect((await submit(remove, cookie)).status).toBe(303);
  const cart = await cmsCheckoutRequest(request(), "tancommerceGetCart", {});
  expect(await cart.json()).toMatchObject({ result: { items: [] } });
  await commitDocument("product_attribute", "color", { name: "Color", published: true });
  await commitDocument("product_attribute_term", "blue", {
    name: "Blue",
    attribute: "color",
    published: true,
  });
  await commitDocument("product", "cup", {
    title: "Cup",
    productType: "variable",
    attributeTerms: ["blue"],
    published: true,
  });
  await commitDocument("product_variant", "cup-v", {
    product: "cup",
    sku: "cup",
    currency: "USD",
    priceCents: 1000,
    inventory: 10,
    published: true,
    variationAttributeTerms: [],
    variationAnyAttributes: ["color"],
  });
  const variableBundle = await loadStorefrontBundle("gift");
  expect(variableBundle?.components[0].variable?.attributes[0].terms[0].id).toBe("blue");
  const variableForm = new FormData();
  variableForm.set("bundleMode", "add");
  variableForm.set("bundleProductId", "gift");
  variableForm.set("quantity", "1");
  variableForm.set("bundleVariableProduct:cup", "cup");
  variableForm.set("bundleQuantity:cup", "1");
  variableForm.set("bundleTerm:cup", "not-published");
  expect((await submit(variableForm, cookie)).status).toBe(409);
  variableForm.set("bundleTerm:cup", "blue");
  expect((await submit(variableForm, cookie)).status).toBe(303);
  expect((await quote()).result).toMatchObject({
    subtotal: 900,
    items: [{ variantId: "gift-v" }, { variantId: "cup-v" }],
  });
  vi.stubEnv("TANCOMMERCE_PRODUCT_BUNDLES", "false");
  expect(await loadStorefrontBundle("gift")).toBeNull();
  expect((await submit(form, cookie)).status).toBe(404);
}, 30_000);

it("parses and renders variable bundle choices without accepting orphaned terms", () => {
  const form = new FormData();
  form.set("bundleMode", "add");
  form.set("bundleProductId", "gift");
  form.set("quantity", "1");
  form.set("bundleVariableProduct:shirt", "shirt-product");
  form.set("bundleQuantity:shirt", "2");
  form.append("bundleTerm:shirt", "blue");
  expect(parseBundleForm(form)).toEqual({
    mode: "add",
    productId: "gift",
    quantity: 1,
    selection: [
      { key: "shirt", productId: "shirt-product", attributeTermIds: ["blue"], quantity: 2 },
    ],
  });
  form.append("bundleTerm:other", "red");
  expect(parseBundleForm(form)).toBeNull();
  const markup = renderToStaticMarkup(
    <ProductBundleAction
      bundle={{
        productId: "gift",
        components: [
          {
            key: "shirt",
            title: "Shirt",
            min: 1,
            max: 2,
            defaultQuantity: 1,
            variants: [{ id: "any", sku: "any" }],
            variable: {
              productId: "shirt-product",
              attributes: [{ id: "color", name: "Color", terms: [{ id: "blue", name: "Blue" }] }],
            },
          },
        ],
      }}
    />,
  );
  expect(markup).toContain('name="bundleTerm:shirt"');
  expect(markup).toContain('value="blue"');
});

it.each(["standard", "tabular", "grid"] as const)(
  "renders the %s layout with the same form fields",
  (layout) => {
    const markup = renderToStaticMarkup(
      <ProductBundleAction
        bundle={{
          productId: "gift",
          layout,
          components: [
            {
              key: "cup",
              title: "Cup",
              min: 0,
              max: 3,
              defaultQuantity: 1,
              variants: [{ id: "cup-v", sku: "CUP" }],
            },
          ],
        }}
      />,
    );
    expect(markup).toContain('name="bundleVariant:cup"');
    expect(markup).toContain('name="bundleQuantity:cup"');
    expect(markup.includes("<table")).toBe(layout === "tabular");
    expect(markup.includes("sm:grid-cols-2")).toBe(layout === "grid");
  },
);
