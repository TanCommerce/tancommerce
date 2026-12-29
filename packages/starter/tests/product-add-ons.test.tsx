import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeStore, commitDocument } from "@tanstack/cms-core/server";
import { productAddOnsCms, productAddOnsPricing } from "@tancommerce/product-add-ons";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import { cartSchema } from "../src/cart-collection.ts";
import { addToCart, cmsCheckoutRequest } from "../src/checkout-host.ts";
import { createStorefrontCms } from "../src/checkout-server.ts";
import { ProductAddOnFields } from "../src/product-add-on-fields.tsx";
import { configureProductAddOns, loadProductAddOns } from "../src/product-add-ons.server.ts";
import {
  addOnFieldName,
  parseAddOnForm,
  productAddOnSelectionLines,
} from "../src/product-add-ons.ts";

vi.mock("../src/product-image.tsx", () => ({
  ProductImage: ({ src, alt }: { src: string; alt: string }) => <img src={src} alt={alt} />,
}));

const origin = "https://store.example.test";
let dataDir: string | undefined;

afterEach(async () => {
  await closeStore();
  configureProductAddOns(false);
  vi.unstubAllEnvs();
  if (dataDir) {
    await rm(dataDir, { recursive: true, force: true });
  }
});

it("parses choices, checkboxes and text without accepting duplicate or malformed fields", () => {
  const form = new FormData();
  form.append(addOnFieldName("choice", "group", "wrap"), "box");
  form.append(addOnFieldName("checkbox", "group", "extras"), "one");
  form.append(addOnFieldName("checkbox", "group", "extras"), "two");
  form.append(addOnFieldName("text", "group", "message"), "Hello");
  expect(parseAddOnForm(form)).toEqual([
    { groupId: "group", fieldKey: "wrap", value: "box" },
    { groupId: "group", fieldKey: "extras", value: ["one", "two"] },
    { groupId: "group", fieldKey: "message", value: "Hello" },
  ]);
  form.append(addOnFieldName("choice", "group", "wrap"), "paper");
  expect(parseAddOnForm(form)).toBeNull();
  const invalid = new FormData();
  invalid.append("addOn:choice:not-json", "box");
  expect(parseAddOnForm(invalid)).toBeNull();
});

it("renders and submits server-priced product options through the storefront", async () => {
  vi.stubEnv("TANCOMMERCE_SITE_ORIGIN", origin);
  vi.stubEnv("TANCOMMERCE_SHOPPER_SECRET", "testing-only-storefront-cookie-signing-key");
  dataDir = await mkdtemp(join(tmpdir(), "starter-product-add-ons-"));
  createStorefrontCms({
    dataDir,
    commercePlugins: [productAddOnsCms()],
    itemPricingExtensions: [productAddOnsPricing()],
  });
  await commitDocument("product", "mug", { title: "Mug", published: true });
  await commitDocument("product_variant", "sand", {
    product: "mug",
    sku: "SAND",
    currency: "USD",
    priceCents: 1000,
    inventory: 10,
    published: true,
  });
  await commitDocument("product_add_on_group", "wrap", {
    name: "Gift options",
    scope: "global",
    enabled: true,
    published: false,
    fields: [
      {
        key: "box",
        label: "Gift wrap",
        type: "choice",
        required: true,
        display: "radio",
        titleStyle: "heading",
        description: "Choose the wrapping for this gift.",
        defaultOption: "yes",
        options: [
          { key: "yes", label: "Box", price: { mode: "flat", amount: 500, currency: "USD" } },
        ],
      },
      {
        key: "message",
        label: "Message",
        type: "text",
        maxLength: 100,
        titleStyle: "hidden",
        description: "<script>plain text</script>",
      },
      {
        key: "instructions",
        label: "Instructions",
        type: "text",
        format: "long",
        placeholder: "Enter instructions",
      },
      { key: "email", label: "Contact", type: "text", restriction: "email" },
      {
        key: "design",
        label: "Design",
        type: "choice",
        display: "images",
        options: [{ key: "blue", label: "Blue", image: "/api/media/blue" }],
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
      {
        key: "section",
        label: "Delivery",
        type: "heading",
        description: "<strong>Delivery</strong> details <script>evil()</script>",
      },
      {
        key: "count",
        label: "Extra quantity",
        type: "quantity",
        min: 1,
        max: 5,
        defaultQuantity: 3,
      },
      {
        key: "contribution",
        label: "Contribution",
        type: "customer-price",
        currency: "USD",
        minAmount: 100,
        maxAmount: 500,
        defaultAmount: 325,
      },
      {
        key: "date",
        label: "Gift date",
        type: "date",
        minDate: "2028-02-01",
        maxDate: "2028-02-29",
        price: { mode: "flat", amount: 200, currency: "USD" },
      },
    ],
  });
  const request = new Request(origin + "/products/mug");
  const groups = await loadProductAddOns(request, "mug");
  expect(groups).toHaveLength(1);
  const html = renderToStaticMarkup(createElement(ProductAddOnFields, { groups: groups ?? [] }));
  expect(html).toContain("Gift wrap");
  expect(html).toContain("Gift date");
  expect(html).toContain('type="radio"');
  expect(html).toContain('checked="" value="yes"');
  expect(html).toContain('checked="" value="card"');
  expect(html).not.toContain(">Old<");
  expect(html).toContain("<textarea");
  expect(html).toContain('placeholder="Enter instructions"');
  expect(html).toContain('type="email"');
  expect(html).toContain("Design");
  expect(html).toContain("Blue");
  expect(html).toContain('src="/api/media/blue"');
  expect(html).toContain("Choose the wrapping for this gift.");
  expect(html).toContain("<strong>Delivery</strong> details");
  expect(html).not.toContain("evil()");
  expect(html).not.toContain("plain text");
  expect(html).not.toContain("<script>");
  expect(html).toContain('aria-describedby="add-on-description-');
  expect(html).toMatch(/<label[^>]*class="[^"]*sr-only[^"]*"[^>]*>Message<\/label>/);
  expect(html).toContain('type="date"');
  expect(html).toContain('type="number"');
  expect(html).toContain('value="3"');
  expect(html).toContain('value="3.25"');
  expect(html).toContain(">Delivery</h3>");
  expect(html).toContain("$5.00");
  expect(html).toContain("required");
  expect(await loadProductAddOns(request, "missing")).toBeNull();
  const form = new FormData();
  form.set("variantId", "sand");
  form.set("quantity", "2");
  form.set(addOnFieldName("choice", "wrap", "box"), "yes");
  form.set(addOnFieldName("date", "wrap", "date"), "2028-02-29");
  form.set(addOnFieldName("quantity", "wrap", "count"), "3");
  form.set(addOnFieldName("customer-price", "wrap", "contribution"), "3.25");
  const response = await addToCart(
    new Request(origin + "/checkout/cart", {
      method: "POST",
      headers: { origin },
      body: form,
    }),
  );
  expect(response.status).toBe(303);
  const cookie = z.string().parse(response.headers.get("set-cookie")).split(";")[0];
  const cart = await cmsCheckoutRequest(
    new Request(origin, { headers: { cookie } }),
    "tancommerceGetCart",
    {},
  );
  expect(await cart.json()).toMatchObject({
    result: {
      items: [
        {
          variantId: "sand",
          quantity: 2,
          lineAdjustment: 1025,
          configuration: {
            "product-add-ons": [
              { groupId: "wrap", fieldKey: "box", value: "yes" },
              { groupId: "wrap", fieldKey: "count", value: "3" },
              { groupId: "wrap", fieldKey: "contribution", value: "3.25" },
              { groupId: "wrap", fieldKey: "date", value: "2028-02-29" },
            ],
          },
        },
      ],
    },
  });
  form.set(addOnFieldName("customer-price", "wrap", "contribution"), "999");
  const invalidContribution = await addToCart(
    new Request(origin + "/checkout/cart", {
      method: "POST",
      headers: { origin, cookie },
      body: form,
    }),
  );
  expect(invalidContribution.status).toBe(409);
  form.set(addOnFieldName("customer-price", "wrap", "contribution"), "3.25");
  form.set(addOnFieldName("quantity", "wrap", "count"), "6");
  const invalidQuantity = await addToCart(
    new Request(origin + "/checkout/cart", {
      method: "POST",
      headers: { origin, cookie },
      body: form,
    }),
  );
  expect(invalidQuantity.status).toBe(409);
  form.set(addOnFieldName("quantity", "wrap", "count"), "3");
  form.set(addOnFieldName("date", "wrap", "date"), "2028-03-01");
  const invalidDate = await addToCart(
    new Request(origin + "/checkout/cart", {
      method: "POST",
      headers: { origin, cookie },
      body: form,
    }),
  );
  expect(invalidDate.status).toBe(409);
  form.set(addOnFieldName("date", "wrap", "date"), "2028-02-29");
  form.set(addOnFieldName("choice", "wrap", "box"), "forged");
  const rejected = await addToCart(
    new Request(origin + "/checkout/cart", {
      method: "POST",
      headers: { origin, cookie },
      body: form,
    }),
  );
  expect(rejected.status).toBe(409);
}, 30_000);

it("preserves server adjustments and displays only valid saved selections", () => {
  const configuration = {
    "product-add-ons": [
      { groupId: "wrap", fieldKey: "box", value: "yes" },
      { groupId: "extra", fieldKey: "cards", value: ["one", "two"] },
    ],
  };
  const cart = cartSchema.parse({
    currency: "USD",
    items: [
      {
        variantId: "sand",
        productId: "mug",
        quantity: 2,
        unitAmount: 1000,
        currency: "USD",
        lineAdjustment: 500,
        configuration,
      },
    ],
  });
  expect(cart.items[0].lineAdjustment).toBe(500);
  expect(productAddOnSelectionLines(cart.items[0].configuration)).toEqual([
    { key: '["wrap","box"]', text: "box · yes" },
    { key: '["extra","cards"]', text: "cards · one, two" },
  ]);
  expect(
    productAddOnSelectionLines({
      "product-add-ons": [
        {
          groupId: "wrap",
          fieldKey: "box",
          value: "yes",
          label: "Gift wrap",
          displayValue: "Box",
        },
      ],
    }),
  ).toEqual([{ key: '["wrap","box"]', text: "Gift wrap · Box" }]);
  expect(productAddOnSelectionLines({ "product-add-ons": [{ unexpected: true }] })).toEqual([]);
});

it("renders only safe links from add-on description content", () => {
  const html = renderToStaticMarkup(
    createElement(ProductAddOnFields, {
      groups: [
        {
          id: "group",
          position: 0,
          fields: [
            {
              key: "heading",
              label: "Details",
              type: "heading",
              description: "Help",
              descriptionContent: [
                {
                  type: "element",
                  tag: "a",
                  href: "javascript:alert(1)",
                  children: [{ type: "text", text: "Help" }],
                },
                {
                  type: "element",
                  tag: "a",
                  href: "/help",
                  children: [{ type: "text", text: "Local" }],
                },
              ],
            },
          ],
        },
      ],
    }),
  );
  expect(html).toContain('href="/help"');
  expect(html).not.toContain("javascript:");
});

it("shows only cart-enabled add-on price snapshots in cart and checkout", () => {
  const selection = {
    groupId: "gift",
    fieldKey: "wrap",
    value: "box",
    label: "Wrap",
    displayValue: "Box",
    priceDisplay: { amount: 500, currency: "USD", cart: true, order: false },
  };
  expect(productAddOnSelectionLines({ "product-add-ons": [selection] })[0]?.text).toBe(
    "Wrap · Box ($5.00)",
  );
  expect(
    productAddOnSelectionLines({
      "product-add-ons": [
        { ...selection, priceDisplay: { ...selection.priceDisplay, cart: false } },
      ],
    })[0]?.text,
  ).toBe("Wrap · Box");
});
