import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCmsApiHandler } from "@tanstack/cms-api/http";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { closeStore, commitDocument } from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { expect, it } from "vite-plus/test";
import { z } from "zod";
import { createTancommerceDefinition, tancommerce } from "../src/index.ts";
import {
  productAddOnsCms,
  productAddOnsPricing,
  stageProductAddOnUpload,
  readAuthorizedProductAddOnUpload,
} from "../../product-add-ons/src/index.ts";
import type { AddOnUploadAdapter, AddOnUploadRecord } from "../../product-add-ons/src/index.ts";
import { productAddOnsDefinition } from "../../product-add-ons/src/definition.ts";

const call = (owner: string, name: string, input: object, method: "GET" | "POST") => {
  const url = new URL("https://shop.example/api/cms/v1/ops/" + name);
  const headers = {
    "x-test-owner": owner,
    origin: url.origin,
    "content-type": "application/json",
  };
  if (method === "GET") {
    url.searchParams.set("input", JSON.stringify(input));
  }
  return createCmsApiHandler()(
    new Request(url, {
      method,
      headers,
      ...(method === "POST" ? { body: JSON.stringify(input) } : null),
    }),
  );
};

it("revalidates private uploads for the cart owner through checkout and saved carts", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "addon-uploads-"));
  const records = new Map<string, AddOnUploadRecord>();
  let downloads = 0;
  const uploads: AddOnUploadAdapter = {
    async store({ bytes, ...input }) {
      const record: AddOnUploadRecord = {
        ...input,
        id: randomBytes(32).toString("base64url"),
        size: bytes.length,
        scan: "clean",
      };
      records.set(record.id, record);
      return record;
    },
    async readForOrder({ id }) {
      downloads++;
      const record = records.get(id);
      return record
        ? { record, bytes: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1]) }
        : null;
    },
    async resolve({ id }) {
      return records.get(id) ?? null;
    },
  };
  const commerce = createTancommerceDefinition({ cart: true });
  defineCms(
    defineCmsDefinition({ collections: [], plugins: [commerce, productAddOnsDefinition] }),
    {
      blockTypes: [],
      events: { dispatch: "manual" },
      plugins: [
        tancommerce({
          definition: commerce,
          resolveCartOwner: (request) => request.headers.get("x-test-owner"),
          resolveShopperKind: () => "account",
          saveForLater: true,
          itemPricingExtensions: [productAddOnsPricing({ uploads })],
        }),
        productAddOnsCms(),
      ],
      storage: createPgliteStorage,
      dataDir,
      auth: { getUser: () => null },
    },
  );
  try {
    await commitDocument("product", "mug", { title: "Mug", published: true });
    await commitDocument("product_variant", "sand", {
      product: "mug",
      sku: "SAND",
      currency: "USD",
      priceCents: 1000,
      inventory: 20,
      published: true,
    });
    await commitDocument("product_add_on_group", "gift", {
      name: "Gift",
      scope: "product",
      productId: "mug",
      enabled: true,
      published: false,
      fields: [
        {
          key: "art",
          label: "Artwork",
          type: "file",
          required: true,
          maxBytes: 1024,
          mimeTypes: ["image/png"],
          price: { mode: "quantity", amount: 100, currency: "USD" },
        },
      ],
    });
    const file = new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1])], "art.png", {
      type: "image/png",
    });
    const upload = await stageProductAddOnUpload({
      adapter: uploads,
      owner: "a",
      productId: "mug",
      groupId: "gift",
      fieldKey: "art",
      file,
    });
    const input = {
      variantId: "sand",
      quantity: 2,
      configuration: {
        "product-add-ons": [{ groupId: "gift", fieldKey: "art", value: upload.id }],
      },
    };
    expect((await call("b", "tancommerceSetCartItem", input, "POST")).status).toBe(409);
    expect((await call("a", "tancommerceSetCartItem", input, "POST")).status).toBe(200);
    expect(
      (await call("a", "tancommerceSaveCartItemForLater", { variantId: "sand" }, "POST")).status,
    ).toBe(200);
    expect(
      (await call("a", "tancommerceRestoreSavedCartItem", { variantId: "sand" }, "POST")).status,
    ).toBe(200);
    const quote = await call("a", "tancommerceGetCheckoutQuote", {}, "GET");
    expect(quote.status).toBe(200);
    const body = await quote.text();
    expect(body).toContain("art.png");
    expect(body).toContain('"uploadedFile":true');
    expect(body).toContain('"payableAmount":2200');
    const record = records.get(upload.id)!;
    records.set(upload.id, { ...record, scan: "rejected" });
    expect((await call("a", "tancommerceGetCheckoutQuote", {}, "GET")).status).toBe(409);
    records.set(upload.id, record);
    const fresh = await call("a", "tancommerceGetCheckoutQuote", {}, "GET");
    const { result } = z
      .object({ result: z.object({ version: z.string() }) })
      .parse(await fresh.json());
    expect(
      (
        await call(
          "a",
          "tancommerceConfirmCheckout",
          { quoteVersion: result.version, requestId: randomUUID() },
          "POST",
        )
      ).status,
    ).toBe(200);
    await commitDocument("order", "upload-order", {
      orderNumber: "UPLOAD-1",
      checkoutAttemptId: "upload-order",
      currency: "USD",
      published: false,
      items: [
        {
          variantId: "sand",
          quantity: 2,
          unitAmount: 1000,
          configuration: {
            "product-add-ons": [
              {
                groupId: "gift",
                fieldKey: "art",
                value: upload.id,
                label: "Artwork",
                displayValue: "art.png",
                uploadedFile: true,
              },
            ],
          },
        },
      ],
    });
    const download = (allowed: boolean) =>
      readAuthorizedProductAddOnUpload({
        adapter: uploads,
        orderId: "upload-order",
        lineIndex: 0,
        groupId: "gift",
        fieldKey: "art",
        authorize: () => allowed,
      });
    await expect(download(false)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(downloads).toBe(0);
    expect(await download(true)).toMatchObject({ filename: "art.png", mimeType: "image/png" });
  } finally {
    await closeStore();
    await rm(dataDir, { recursive: true, force: true });
  }
}, 30_000);
