import { randomUUID } from "node:crypto";
import {
  commitDocument,
  getAs,
  getStorage,
  listAs,
  publicContext,
} from "@tanstack/cms-core/server";
import { expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import {
  authorizeOwnedDownload,
  consumeOwnedDownloadDelivery,
  listAuthorizedAdminDownloadGrants,
  prepareOwnedDownloadDelivery,
} from "../src/download-entitlements.ts";
import { digitalDownloadFilesSchema } from "../src/download-settings.ts";
import {
  downloadDeliveryEventCollection,
  downloadGrantCollection,
  orderCollection,
  productCollection,
  productVariantCollection,
} from "../src/collections/index.ts";
import { getCheckoutQuote } from "../src/checkout-quote.ts";
import {
  op,
  owner,
  guest,
  otherShopper,
  staff,
  viewer,
  context,
  confirm,
  getQuoteVersion,
  checkoutEvent,
  stripeFixture,
  start,
  webhook,
  webhookSecret,
  setAdjustments,
  setItem,
} from "./checkout-fixture.ts";

it("issues private grants for a zero-total order and authorizes only the owning shopper", async () => {
  await commitDocument("product", "mug", {
    title: "Mug",
    published: true,
    downloadFiles: [{ assetId: "manual-v1", name: "Product manual.pdf" }],
    downloadLimit: 4,
    downloadExpiryDays: 7,
  });
  setAdjustments({ shipping: 0, discount: 2300, tax: 0 });
  expect((await setItem(owner, "sand", 1)).status).toBe(200);
  const quoteResponse = await op("tancommerceGetCheckoutQuote", { token: owner });
  expect(quoteResponse.status).toBe(200);
  expect(await quoteResponse.text()).not.toContain("manual-v1");

  const completed = await confirm(owner, await getQuoteVersion(owner), randomUUID());
  expect(completed.status).toBe(200);
  const orderId = z
    .object({ result: z.object({ orderId: z.string() }) })
    .parse(await completed.json()).result.orderId;
  const grants = await listAs(context, { collection: downloadGrantCollection.name });
  expect(grants.items).toHaveLength(1);
  const grantId = grants.items[0]?.id;
  expect(grantId).toMatch(/^download-[a-f0-9]{64}$/);
  expect(grants.items[0]?.doc).toMatchObject({
    order: orderId,
    assetId: "manual-v1",
    fileName: "Product manual.pdf",
    downloadLimit: 4,
    downloadCount: 0,
  });
  expect(grants.items[0]?.doc.published).toBe(false);

  const listed = await op("tancommerceListMyDownloads", {
    token: owner,
    input: { orderId },
  });
  expect(listed.status).toBe(200);
  const listedBody = await listed.json();
  expect(listedBody).toMatchObject({
    result: {
      orderId,
      items: [{ grantId, fileName: "Product manual.pdf", available: true }],
    },
  });
  expect(JSON.stringify(listedBody)).not.toContain("manual-v1");
  expect(
    (
      await op("tancommerceListMyDownloads", {
        token: otherShopper,
        input: { orderId },
      })
    ).status,
  ).toBe(404);

  const preparedOne = await prepareOwnedDownloadDelivery("tancommerce", "shopper:first", grantId);
  const preparedTwo = await prepareOwnedDownloadDelivery("tancommerce", "shopper:first", grantId);
  expect(preparedOne.expectedDownloadCount).toBe(0);
  expect(preparedTwo.expectedDownloadCount).toBe(0);
  expect(
    (await listAs(context, { collection: downloadDeliveryEventCollection.name })).items,
  ).toHaveLength(0);
  const simultaneous = await Promise.allSettled([
    consumeOwnedDownloadDelivery(
      "tancommerce",
      "shopper:first",
      grantId,
      preparedOne.expectedDownloadCount,
    ),
    consumeOwnedDownloadDelivery(
      "tancommerce",
      "shopper:first",
      grantId,
      preparedTwo.expectedDownloadCount,
    ),
  ]);
  expect(simultaneous.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
  expect(simultaneous.filter(({ status }) => status === "rejected")).toHaveLength(1);
  expect(
    (await listAs(context, { collection: downloadDeliveryEventCollection.name })).items,
  ).toHaveLength(1);
  const authorized = await authorizeOwnedDownload("tancommerce", "shopper:first", grantId);
  expect(authorized).toMatchObject({
    assetId: "manual-v1",
    fileName: "Product manual.pdf",
    orderId,
    authorizedDownloads: 2,
  });
  expect(await authorizeOwnedDownload("tancommerce", "shopper:first", grantId)).toMatchObject({
    authorizedDownloads: 3,
  });
  expect(await authorizeOwnedDownload("tancommerce", "shopper:first", grantId)).toMatchObject({
    authorizedDownloads: 4,
  });
  const deliveryEvents = await listAs(context, {
    collection: downloadDeliveryEventCollection.name,
  });
  expect(deliveryEvents.items).toHaveLength(4);
  expect(deliveryEvents.items[0]?.doc.storeId).toBe("tancommerce");
  expect(
    (await listAs(publicContext(), { collection: downloadDeliveryEventCollection.name })).items,
  ).toHaveLength(0);
  await commitDocument(downloadDeliveryEventCollection.name, "delivery-other-store", {
    storeId: "other-store",
    grantId,
    orderId,
    productId: "other-product",
    variantId: "other-variant",
    fileName: "Other guide.pdf",
    downloadNumber: 1,
    authorizedAt: new Date().toISOString(),
    published: false,
  });
  const reportDate = new Date().toISOString().slice(0, 10);
  const firstReportPage = await op("tancommerceGetDownloadReport", {
    token: staff,
    input: { startDate: reportDate, endDate: reportDate, limit: 2 },
  });
  expect(firstReportPage.status, await firstReportPage.clone().text()).toBe(200);
  const firstReportBody = await firstReportPage.json();
  expect(firstReportBody).toMatchObject({
    result: {
      dateBasis: "download_authorization",
      downloadAuthorizations: 4,
      byDate: [{ date: reportDate, downloadAuthorizations: 4 }],
      items: [
        {
          productId: "mug",
          variantId: expect.any(String),
          fileName: "Product manual.pdf",
          downloadNumber: 4,
        },
        {
          productId: "mug",
          variantId: expect.any(String),
          fileName: "Product manual.pdf",
          downloadNumber: 3,
        },
      ],
      nextCursor: "2",
    },
  });
  expect(JSON.stringify(firstReportBody)).not.toContain("manual-v1");
  const productFilteredReport = await op("tancommerceGetDownloadReport", {
    token: staff,
    input: { startDate: reportDate, endDate: reportDate, productSearch: "mUG", limit: 2 },
  });
  expect(productFilteredReport.status, await productFilteredReport.clone().text()).toBe(200);
  const productFilteredBody = z
    .object({
      result: z.object({
        productSearch: z.string(),
        downloadAuthorizations: z.number(),
        items: z.array(z.object({ productTitle: z.string(), productId: z.string() })),
      }),
    })
    .parse(await productFilteredReport.json());
  expect(productFilteredBody.result).toMatchObject({
    productSearch: "mUG",
    downloadAuthorizations: 4,
  });
  expect(productFilteredBody.result.items[0]).toMatchObject({
    productTitle: "Mug",
    productId: "mug",
  });
  const productTitleSortedReport = await op("tancommerceGetDownloadReport", {
    token: staff,
    input: {
      startDate: reportDate,
      endDate: reportDate,
      sortBy: "productTitle",
      direction: "asc",
      limit: 2,
    },
  });
  expect(productTitleSortedReport.status, await productTitleSortedReport.clone().text()).toBe(200);
  expect(await productTitleSortedReport.json()).toMatchObject({
    result: {
      sortBy: "productTitle",
      direction: "asc",
      items: [{ productTitle: "Mug", productId: "mug" }, { productTitle: "Mug" }],
    },
  });
  const unmatchedProductReport = await op("tancommerceGetDownloadReport", {
    token: staff,
    input: { startDate: reportDate, endDate: reportDate, productSearch: "missing product" },
  });
  expect(unmatchedProductReport.status, await unmatchedProductReport.clone().text()).toBe(200);
  expect(await unmatchedProductReport.json()).toMatchObject({
    result: { productSearch: "missing product", downloadAuthorizations: 0, items: [] },
  });
  const secondReportPage = await op("tancommerceGetDownloadReport", {
    token: staff,
    input: { startDate: reportDate, endDate: reportDate, cursor: "2", limit: 2 },
  });
  expect(secondReportPage.status, await secondReportPage.clone().text()).toBe(200);
  expect(await secondReportPage.json()).toMatchObject({
    result: {
      downloadAuthorizations: 4,
      items: [{ downloadNumber: 2 }, { downloadNumber: 1 }],
      nextCursor: null,
    },
  });
  const downloadCsv = await op("tancommerceExportDownloadReportCsv", {
    token: staff,
    input: { startDate: reportDate, endDate: reportDate },
  });
  expect(downloadCsv.status, await downloadCsv.clone().text()).toBe(200);
  const downloadCsvBody = z
    .object({
      result: z.object({
        status: z.literal("ready"),
        fileName: z.string(),
        rowCount: z.number(),
        timeZone: z.string(),
        csv: z.string(),
      }),
    })
    .parse(await downloadCsv.json());
  expect(downloadCsvBody.result).toMatchObject({
    fileName: `tancommerce-downloads-${reportDate}-${reportDate}.csv`,
    rowCount: 4,
    timeZone: expect.any(String),
  });
  expect(downloadCsvBody.result.csv).toContain("download_authorization");
  expect(downloadCsvBody.result.csv).toContain("Product manual.pdf");
  expect(downloadCsvBody.result.csv).not.toContain("manual-v1");
  const filteredDownloadCsv = await op("tancommerceExportDownloadReportCsv", {
    token: staff,
    input: { startDate: reportDate, endDate: reportDate, productSearch: "mug" },
  });
  expect(filteredDownloadCsv.status, await filteredDownloadCsv.clone().text()).toBe(200);
  const filteredDownloadCsvBody = z
    .object({
      result: z.object({
        status: z.literal("ready"),
        rowCount: z.number(),
        productSearch: z.string(),
        csv: z.string(),
      }),
    })
    .parse(await filteredDownloadCsv.json());
  expect(filteredDownloadCsvBody.result).toMatchObject({ rowCount: 4, productSearch: "mug" });
  expect(filteredDownloadCsvBody.result.csv).toContain("product_search");
  expect(filteredDownloadCsvBody.result.csv).toContain("Mug,mug");
  const storage = await getStorage();
  const getDocuments = storage.getDocuments.bind(storage);
  storage.getDocuments = async (collection, ids) => {
    if (collection === productCollection.name) {
      throw new Error("product storage unavailable");
    }
    return getDocuments(collection, ids);
  };
  try {
    const failedFilteredReport = await op("tancommerceGetDownloadReport", {
      token: staff,
      input: { startDate: reportDate, endDate: reportDate, productSearch: "mug" },
    });
    expect(failedFilteredReport.status).toBe(500);
    expect(await failedFilteredReport.text()).not.toContain("product storage unavailable");
  } finally {
    storage.getDocuments = getDocuments;
  }
  await storage.deleteDocument(productCollection.name, "mug");
  const deletedProductReport = await op("tancommerceGetDownloadReport", {
    token: staff,
    input: { startDate: reportDate, endDate: reportDate, productSearch: "mug" },
  });
  expect(deletedProductReport.status, await deletedProductReport.clone().text()).toBe(200);
  expect(await deletedProductReport.json()).toMatchObject({
    result: { productSearch: "mug", downloadAuthorizations: 0, items: [] },
  });
  expect(
    (
      await op("tancommerceGetDownloadReport", {
        input: { startDate: reportDate, endDate: reportDate },
      })
    ).status,
  ).toBe(403);
  expect(
    (
      await op("tancommerceExportDownloadReportCsv", {
        input: { startDate: reportDate, endDate: reportDate },
      })
    ).status,
  ).toBe(403);
  expect(
    (
      await op("tancommerceGetDownloadReport", {
        token: viewer,
        input: { startDate: reportDate, endDate: reportDate },
      })
    ).status,
  ).toBe(403);
  await expect(authorizeOwnedDownload("tancommerce", "shopper:first", grantId)).rejects.toThrow(
    "Download is unavailable.",
  );
  await expect(authorizeOwnedDownload("tancommerce", "shopper:second", grantId)).rejects.toThrow(
    "Download is unavailable.",
  );

  const grantRecord = grants.items[0];
  if (!grantRecord) {
    throw new Error("The download grant was not persisted.");
  }
  await commitDocument("download_grant", grantId, {
    ...grantRecord.doc,
    downloadCount: 0,
    expiresAt: "2020-01-01T00:00:00.000Z",
  });
  await expect(authorizeOwnedDownload("tancommerce", "shopper:first", grantId)).rejects.toThrow(
    "Download is unavailable.",
  );
  await commitDocument("download_grant", grantId, {
    ...grantRecord.doc,
    downloadCount: 0,
    expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    revokedAt: new Date().toISOString(),
  });
  await expect(authorizeOwnedDownload("tancommerce", "shopper:first", grantId)).rejects.toThrow(
    "Download is unavailable.",
  );

  const order = await getAs(context, { collection: "order", id: orderId });
  expect(order).toBeDefined();
  await commitDocument("order", orderId, {
    ...order?.doc,
    status: "partially_refunded",
    paymentStatus: "partially_refunded",
  });
  await expect(authorizeOwnedDownload("tancommerce", "shopper:first", grantId)).rejects.toThrow(
    "Download is unavailable.",
  );
  await commitDocument("order", orderId, {
    ...order?.doc,
    status: "refunded",
    paymentStatus: "refunded",
  });
  await expect(authorizeOwnedDownload("tancommerce", "shopper:first", grantId)).rejects.toThrow(
    "Download is unavailable.",
  );
  expect(
    (await listAs(context, { collection: downloadDeliveryEventCollection.name })).items,
  ).toHaveLength(5);
}, 20_000);

it("rejects unpaid orders, expired grants, and publicly readable download metadata", async () => {
  const files = productCollection.fields.find(({ name }) => name === "downloadFiles");
  const grantAsset = downloadGrantCollection.fields.find(({ name }) => name === "assetId");
  expect(files).toMatchObject({ access: { read: expect.anything() } });
  expect(grantAsset).toMatchObject({ access: { read: [] } });
  expect(downloadGrantCollection.access).toMatchObject({ read: [], create: [], update: [] });
  expect(downloadDeliveryEventCollection.access).toMatchObject({
    read: [],
    create: [],
    update: [],
    delete: [],
  });
  expect(productCollection.fields.find(({ name }) => name === "downloadFiles")).toMatchObject({
    input: "privateDownloadFiles",
  });
  expect(
    productVariantCollection.fields.find(({ name }) => name === "downloadFiles"),
  ).toMatchObject({
    input: "privateDownloadFiles",
  });
  expect(
    digitalDownloadFilesSchema.safeParse([
      { assetId: "https://files.example.test/manual.pdf", name: "Manual.pdf" },
    ]).success,
  ).toBe(false);
  expect(
    digitalDownloadFilesSchema.safeParse([
      { assetId: "same-asset", name: "Manual.pdf" },
      { assetId: "same-asset", name: "Manual copy.pdf" },
    ]).success,
  ).toBe(false);
  expect(
    digitalDownloadFilesSchema.safeParse([{ assetId: "guide", name: "../Guide.pdf" }]).success,
  ).toBe(false);

  await commitDocument("product", "mug", {
    title: "Mug",
    published: true,
    downloadFiles: [{ assetId: "restricted-guide", name: "Guide.pdf" }],
    downloadLimit: 0,
    downloadExpiryDays: 0,
  });
  const publicProduct = await getAs(publicContext(), { collection: "product", id: "mug" });
  expect(publicProduct?.doc).not.toHaveProperty("downloadFiles");
  expect(publicProduct?.doc).not.toHaveProperty("downloadLimit");
  expect(
    (await listAs(publicContext(), { collection: downloadGrantCollection.name })).items,
  ).toHaveLength(0);
  expect((await setItem(owner, "sand", 1)).status).toBe(200);
  const quoteResponse = await op("tancommerceGetCheckoutQuote", { token: owner });
  const quote = z
    .object({ result: z.object({ version: z.string() }) })
    .parse(await quoteResponse.json());
  const pending = await confirm(owner, quote.result.version, randomUUID());
  expect(pending.status).toBe(200);
  const pendingResult = z
    .object({ result: z.object({ id: z.string() }) })
    .parse(await pending.json());
  const listUnpaid = await op("tancommerceListMyDownloads", {
    token: owner,
    input: { orderId: pendingResult.result.id },
  });
  expect(listUnpaid.status).toBe(404);
}, 20_000);

it("filters download reports and CSV by exact order ID within the current store", async () => {
  const now = new Date();
  const startDate = new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10);
  const endDate = new Date(now.getTime() + 86_400_000).toISOString().slice(0, 10);
  const authorizedAt = now.toISOString();
  const selectedOrderId = "report-order-selected";
  for (const [id, storeId, orderId] of [
    ["report-selected-one", "tancommerce", selectedOrderId],
    ["report-selected-two", "tancommerce", selectedOrderId],
    ["report-other-order", "tancommerce", "report-order-other"],
    ["report-empty-customer-email", "tancommerce", "report-order-empty-customer-email"],
    ["report-missing-order", "tancommerce", "report-order-missing"],
    ["report-other-store", "other-store", selectedOrderId],
  ]) {
    await commitDocument(downloadDeliveryEventCollection.name, id, {
      storeId,
      grantId: `download-${id}`,
      orderId,
      productId: "report-product",
      variantId: "report-variant",
      fileName: `${id}.pdf`,
      downloadNumber: 1,
      authorizedAt,
      published: false,
    });
  }
  for (const [orderId, orderNumber, customerEmail] of [
    [selectedOrderId, "TC-SELECTED", "Buyer+first@example.test"],
    ["report-order-other", "TC-OTHER", "Other@example.test"],
    ["report-order-empty-customer-email", "TC-EMPTY-EMAIL", ""],
  ]) {
    await commitDocument(orderCollection.name, orderId, {
      orderNumber,
      customerEmail,
      checkoutAttemptId: `attempt-${orderId}`,
      amount: 0,
      currency: "USD",
      items: [],
      fulfillmentStatus: "ready",
      status: "paid",
      paymentStatus: "paid",
      published: false,
    });
  }

  const reportResponse = await op("tancommerceGetDownloadReport", {
    token: staff,
    input: { startDate, endDate, orderId: selectedOrderId },
  });
  expect(reportResponse.status, await reportResponse.clone().text()).toBe(200);
  const report = z
    .object({
      result: z.object({
        orderId: z.string(),
        downloadAuthorizations: z.number(),
        byDate: z.array(z.object({ downloadAuthorizations: z.number() })),
        items: z.array(z.object({ orderId: z.string(), fileName: z.string() })),
      }),
    })
    .parse(await reportResponse.json()).result;
  expect(report).toMatchObject({
    orderId: selectedOrderId,
    downloadAuthorizations: 2,
    byDate: [{ downloadAuthorizations: 2 }],
    items: [
      { orderId: selectedOrderId, fileName: "report-selected-one.pdf" },
      { orderId: selectedOrderId, fileName: "report-selected-two.pdf" },
    ],
  });

  const csvResponse = await op("tancommerceExportDownloadReportCsv", {
    token: staff,
    input: { startDate, endDate, orderId: selectedOrderId },
  });
  expect(csvResponse.status, await csvResponse.clone().text()).toBe(200);
  const csv = z
    .object({
      result: z.object({ status: z.literal("ready"), rowCount: z.number(), csv: z.string() }),
    })
    .parse(await csvResponse.json()).result;
  expect(csv).toMatchObject({ rowCount: 2 });
  expect(csv.csv).toContain("order_id_filter");
  expect(csv.csv).toContain(
    `report,${startDate},${endDate},UTC,download_authorization,,${selectedOrderId},all,date,desc`,
  );
  expect(csv.csv).not.toContain("report-order-other");
  expect(csv.csv).not.toContain("report-other-store");

  const numberFilteredResponse = await op("tancommerceGetDownloadReport", {
    token: staff,
    input: { startDate, endDate, orderNumber: " tc-selected " },
  });
  expect(numberFilteredResponse.status, await numberFilteredResponse.clone().text()).toBe(200);
  expect(await numberFilteredResponse.json()).toMatchObject({
    result: {
      orderNumber: "tc-selected",
      downloadAuthorizations: 2,
      items: [{ orderId: selectedOrderId }, { orderId: selectedOrderId }],
    },
  });
  const numberFilteredCsvResponse = await op("tancommerceExportDownloadReportCsv", {
    token: staff,
    input: { startDate, endDate, orderNumber: "TC-SELECTED" },
  });
  expect(numberFilteredCsvResponse.status, await numberFilteredCsvResponse.clone().text()).toBe(
    200,
  );
  const numberFilteredCsv = z
    .object({
      result: z.object({ status: z.literal("ready"), rowCount: z.number(), csv: z.string() }),
    })
    .parse(await numberFilteredCsvResponse.json()).result;
  expect(numberFilteredCsv.rowCount).toBe(2);
  expect(numberFilteredCsv.csv).toContain("order_number_filter");
  expect(numberFilteredCsv.csv).toContain("TC-SELECTED");
  expect(numberFilteredCsv.csv).not.toContain("TC-OTHER");

  const customerFilteredResponse = await op("tancommerceGetDownloadReport", {
    token: staff,
    input: { startDate, endDate, customerEmailSearch: "  BUYER+  " },
  });
  expect(customerFilteredResponse.status, await customerFilteredResponse.clone().text()).toBe(200);
  const customerFilteredBody = await customerFilteredResponse.text();
  expect(customerFilteredBody).toContain('"customerEmailSearch":"BUYER+"');
  expect(customerFilteredBody).toContain('"downloadAuthorizations":2');
  expect(customerFilteredBody).not.toContain("Buyer+first@example.test");
  expect(customerFilteredBody).not.toContain("Other@example.test");
  expect(customerFilteredBody).toContain("report-selected-one.pdf");
  expect(customerFilteredBody).not.toContain("report-other-order.pdf");
  expect(customerFilteredBody).not.toContain("report-empty-customer-email.pdf");
  expect(customerFilteredBody).not.toContain("report-missing-order.pdf");

  const customerFilteredCsvResponse = await op("tancommerceExportDownloadReportCsv", {
    token: staff,
    input: { startDate, endDate, customerEmailSearch: "BUYER+" },
  });
  expect(customerFilteredCsvResponse.status, await customerFilteredCsvResponse.clone().text()).toBe(
    200,
  );
  const customerFilteredCsv = z
    .object({
      result: z.object({ status: z.literal("ready"), rowCount: z.number(), csv: z.string() }),
    })
    .parse(await customerFilteredCsvResponse.json()).result;
  expect(customerFilteredCsv.rowCount).toBe(2);
  expect(customerFilteredCsv.csv).toContain("customer_email_filter");
  expect(customerFilteredCsv.csv).toContain("BUYER+");
  expect(customerFilteredCsv.csv).not.toContain("Buyer+first@example.test");
  expect(customerFilteredCsv.csv).not.toContain("Other.pdf");

  const allCustomerFilters = await op("tancommerceGetDownloadReport", {
    token: staff,
    input: {
      startDate,
      endDate,
      orderId: selectedOrderId,
      customerEmailSearch: "other",
      filterMatch: "all",
    },
  });
  expect(allCustomerFilters.status, await allCustomerFilters.clone().text()).toBe(200);
  expect(await allCustomerFilters.json()).toMatchObject({
    result: { downloadAuthorizations: 0, items: [] },
  });
  const anyCustomerFilters = await op("tancommerceGetDownloadReport", {
    token: staff,
    input: {
      startDate,
      endDate,
      orderId: selectedOrderId,
      customerEmailSearch: "other",
      filterMatch: "any",
    },
  });
  expect(anyCustomerFilters.status, await anyCustomerFilters.clone().text()).toBe(200);
  expect(await anyCustomerFilters.json()).toMatchObject({
    result: { downloadAuthorizations: 3, filterMatch: "any" },
  });

  const allOrderFilters = await op("tancommerceGetDownloadReport", {
    token: staff,
    input: {
      startDate,
      endDate,
      orderId: selectedOrderId,
      orderNumber: "TC-OTHER",
      filterMatch: "all",
    },
  });
  expect(allOrderFilters.status, await allOrderFilters.clone().text()).toBe(200);
  expect(await allOrderFilters.json()).toMatchObject({
    result: { downloadAuthorizations: 0, items: [] },
  });
  const anyOrderFilters = await op("tancommerceGetDownloadReport", {
    token: staff,
    input: {
      startDate,
      endDate,
      orderId: selectedOrderId,
      orderNumber: "TC-OTHER",
      filterMatch: "any",
    },
  });
  expect(anyOrderFilters.status, await anyOrderFilters.clone().text()).toBe(200);
  expect(await anyOrderFilters.json()).toMatchObject({
    result: { downloadAuthorizations: 3, filterMatch: "any" },
  });

  const storage = await getStorage();
  const getDocuments = storage.getDocuments.bind(storage);
  storage.getDocuments = async (collection, ids) => {
    if (collection === orderCollection.name) {
      throw new Error("order storage unavailable");
    }
    return getDocuments(collection, ids);
  };
  try {
    const failedOrderLookup = await op("tancommerceGetDownloadReport", {
      token: staff,
      input: { startDate, endDate, customerEmailSearch: "buyer" },
    });
    expect(failedOrderLookup.status).toBe(500);
    expect(await failedOrderLookup.text()).not.toContain("order storage unavailable");
  } finally {
    storage.getDocuments = getDocuments;
  }
  storage.getDocuments = async (collection, ids) => {
    const rows = await getDocuments(collection, ids);
    return collection === orderCollection.name
      ? rows.map((row) => ({ ...row, doc: { ...row.doc, customerEmail: 7 } }))
      : rows;
  };
  try {
    const malformedCustomerLookup = await op("tancommerceGetDownloadReport", {
      token: staff,
      input: { startDate, endDate, customerEmailSearch: "buyer" },
    });
    expect(malformedCustomerLookup.status).toBe(500);
    expect(await malformedCustomerLookup.text()).not.toContain("customerEmail");
  } finally {
    storage.getDocuments = getDocuments;
  }

  const invalidOrderId = await op("tancommerceGetDownloadReport", {
    token: staff,
    input: { startDate, endDate, orderId: "   " },
  });
  expect(invalidOrderId.status).toBe(400);
  const invalidOrderNumber = await op("tancommerceGetDownloadReport", {
    token: staff,
    input: { startDate, endDate, orderNumber: "   " },
  });
  expect(invalidOrderNumber.status).toBe(400);
  const invalidCustomerSearch = await op("tancommerceGetDownloadReport", {
    token: staff,
    input: { startDate, endDate, customerEmailSearch: "   " },
  });
  expect(invalidCustomerSearch.status).toBe(400);
});

it("fails closed when a recorded download event is malformed", async () => {
  const reportDate = new Date().toISOString().slice(0, 10);
  await commitDocument(downloadDeliveryEventCollection.name, "delivery-malformed", {
    storeId: "tancommerce",
    grantId: "download-malformed",
    orderId: "checkout-malformed",
    productId: "mug",
    variantId: "sand",
    fileName: "Guide.pdf",
    downloadNumber: 100_001,
    authorizedAt: new Date().toISOString(),
    published: false,
  });

  const response = await op("tancommerceGetDownloadReport", {
    token: staff,
    input: { startDate: reportDate, endDate: reportDate },
  });
  expect(response.status, await response.clone().text()).toBe(409);
});

it("fails closed when marketplace checkout includes downloadable products", async () => {
  await commitDocument("product", "mug", {
    title: "Mug",
    published: true,
    downloadFiles: [{ assetId: "seller-guide-v1", name: "Seller guide.pdf" }],
    downloadLimit: 0,
    downloadExpiryDays: 0,
  });
  expect((await setItem(owner, "sand", 1)).status).toBe(200);
  const pricing = {
    request: new Request("https://store.example.test/checkout"),
    marketplace: {
      lockForCheckout: async () => {},
      resolve: async () => ({
        marketplaceId: "market-a",
        policyRevision: "v1",
        defaultCommissionBps: 1000,
        feeBearer: "platform" as const,
        routing: "payment" as const,
        lines: [{ variantId: "sand", sellerId: "seller-a" }],
        discounts: [],
      }),
    },
  };
  await expect(getCheckoutQuote("tancommerce", "shopper:first", pricing)).rejects.toMatchObject({
    code: "CONFLICT",
    details: { reason: "MARKETPLACE_DOWNLOADS_UNSUPPORTED" },
  });
}, 20_000);

it("issues grants from captured Stripe and independently verified provider settlements", async () => {
  await commitDocument("product", "mug", {
    title: "Mug",
    published: true,
    downloadFiles: [{ assetId: "stripe-manual-v2", name: "Manual.pdf" }],
    downloadLimit: 0,
    downloadExpiryDays: 0,
  });
  expect((await setItem(owner, "sand", 1)).status).toBe(200);
  const stripeCheckout = await confirm(owner, await getQuoteVersion(owner), randomUUID());
  expect(stripeCheckout.status).toBe(200);
  const stripeId = z
    .object({ result: z.object({ id: z.string() }) })
    .parse(await stripeCheckout.json()).result.id;
  const stripe = stripeFixture();
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  const startStripe = await start(owner, stripeId);
  expect(startStripe.status).toBe(200);
  const stripeSession = [...stripe.created.values()][0];
  expect(stripeSession).toBeDefined();
  if (!stripeSession) {
    throw new Error("Stripe fixture checkout session was not created.");
  }
  stripe.capture(stripeSession);
  expect((await webhook(checkoutEvent("evt_downloadstripe", stripeSession))).status).toBe(204);
  expect((await listAs(context, { collection: downloadGrantCollection.name })).items).toHaveLength(
    1,
  );

  await commitDocument("product", "mug", {
    title: "Mug",
    published: true,
    downloadFiles: [{ assetId: "provider-manual-v3", name: "Provider manual.pdf" }],
    downloadLimit: 1,
    downloadExpiryDays: 0,
  });
  expect((await setItem(owner, "sand", 1)).status).toBe(200);
  const providerCheckout = await confirm(owner, await getQuoteVersion(owner), randomUUID());
  expect(providerCheckout.status).toBe(200);
  const providerId = z
    .object({ result: z.object({ id: z.string() }) })
    .parse(await providerCheckout.json()).result.id;
  const providerStart = await op("tancommerceStartProviderCheckout", {
    token: owner,
    method: "POST",
    input: { checkoutId: providerId, customerEmail: "buyer@example.test", providerId: "fixture" },
  });
  expect(providerStart.status).toBe(200);
  const providerReconciliation = await op("tancommerceReconcileProviderCheckout", {
    token: owner,
    method: "POST",
    input: { checkoutId: providerId },
  });
  expect(providerReconciliation.status).toBe(200);
  expect(await providerReconciliation.json()).toMatchObject({ result: { status: "paid" } });
  const grants = await listAs(context, { collection: downloadGrantCollection.name });
  expect(grants.items).toHaveLength(2);
  expect(grants.items.map(({ doc }) => doc.assetId)).toEqual(
    expect.arrayContaining(["stripe-manual-v2", "provider-manual-v3"]),
  );
}, 30_000);

async function completeDownloadLibraryFixtureOrder(token: string) {
  expect((await setItem(token, "sand", 1)).status).toBe(200);
  const response = await confirm(token, await getQuoteVersion(token), randomUUID());
  expect(response.status).toBe(200);
  return z.object({ result: z.object({ orderId: z.string() }) }).parse(await response.json()).result
    .orderId;
}

it("lists downloads across owned orders and skips other shoppers and physical orders", async () => {
  setAdjustments({ shipping: 0, discount: 2300, tax: 0 });
  await completeDownloadLibraryFixtureOrder(owner);
  const orders = [];
  for (const name of ["First guide.pdf", "Second guide.pdf", "Other account.pdf"]) {
    await commitDocument("product", "mug", {
      title: "Mug",
      published: true,
      virtual: true,
      downloadFiles: [{ assetId: "private-fixture", name }],
      downloadLimit: 3,
    });
    const orderId = await completeDownloadLibraryFixtureOrder(
      name === "Other account.pdf" ? otherShopper : owner,
    );
    orders.push({ orderId, downloads: [{ fileName: name, available: true }] });
  }
  const expected = orders.slice(0, 2).sort((a, b) => a.orderId.localeCompare(b.orderId));
  const response = await op("tancommerceListMyDownloadLibrary", { token: owner });
  expect(response.status).toBe(200);
  const body = await response.json();
  expect(body).toMatchObject({ result: { orders: expected, nextCursor: null } });
  expect(JSON.stringify(body)).not.toContain("private-fixture");
  const continued = await op("tancommerceListMyDownloadLibrary", {
    token: owner,
    input: { cursor: expected[0]?.orderId },
  });
  expect(continued.status).toBe(200);
  expect(await continued.json()).toMatchObject({ result: { orders: expected.slice(1) } });
  expect((await op("tancommerceListMyDownloadLibrary", { token: guest })).status).toBe(401);
});

it("retains only unaffected downloads after an attributed partial refund", async () => {
  await commitDocument("product", "mug", {
    title: "Mug",
    published: true,
    downloadFiles: [{ assetId: "refund-manual", name: "Manual.pdf" }],
    downloadLimit: 3,
    downloadExpiryDays: 0,
  });
  expect((await setItem(owner, "sand", 1)).status).toBe(200);
  expect((await setItem(owner, "slate", 1)).status).toBe(200);
  const checkout = await confirm(owner, await getQuoteVersion(owner), randomUUID());
  expect(checkout.status).toBe(200);
  const {
    result: { id },
  } = z.object({ result: z.object({ id: z.string() }) }).parse(await checkout.json());
  const stripe = stripeFixture();
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  expect((await start(owner, id)).status).toBe(200);
  const session = [...stripe.created.values()][0];
  if (!session) {
    throw new Error("Stripe fixture checkout session was not created.");
  }
  stripe.capture(session);
  expect((await webhook(checkoutEvent("evt_downloadpartialrefund", session))).status).toBe(204);
  const allGrants = (await listAs(context, { collection: downloadGrantCollection.name })).items;
  const grants = allGrants.filter((row) => row.doc.order === id);
  const sand = grants.find((row) => row.doc.variantId === "sand");
  const slate = grants.find((row) => row.doc.variantId === "slate");
  if (!sand || !slate) {
    throw new Error("Expected both digital grants.");
  }
  const order = await getAs(context, { collection: "order", id });
  if (!order) {
    throw new Error("Expected paid order.");
  }
  const entry = {
    requestId: randomUUID(),
    digest: "a".repeat(64),
    actor: "staff",
    amount: 2300,
    currency: "USD",
    method: "manual",
    status: "recorded",
    externalReference: "manual-refund",
    createdAt: Date.now(),
    components: {
      items: [{ variantId: "sand", quantity: 1, amount: 2300, taxAmount: 0, taxes: [] }],
      fees: [],
    },
  };
  const prepared = await prepareOwnedDownloadDelivery("tancommerce", "shopper:first", sand.id);
  const updated = {
    ...order.doc,
    status: "partially_refunded",
    paymentStatus: "partially_refunded",
    refundedAmount: 2300,
    refundLedger: { orderId: id, entries: [entry] },
  };
  await commitDocument("order", id, updated);
  await expect(
    consumeOwnedDownloadDelivery(
      "tancommerce",
      "shopper:first",
      sand.id,
      prepared.expectedDownloadCount,
    ),
  ).rejects.toThrow("Download is unavailable.");
  await expect(authorizeOwnedDownload("tancommerce", "shopper:first", sand.id)).rejects.toThrow(
    "Download is unavailable.",
  );
  await expect(
    authorizeOwnedDownload("tancommerce", "shopper:first", slate.id),
  ).resolves.toMatchObject({ assetId: "refund-manual" });
  await expect(authorizeOwnedDownload("tancommerce", "shopper:second", slate.id)).rejects.toThrow(
    "Download is unavailable.",
  );
  const list = await op("tancommerceListMyDownloads", { token: owner, input: { orderId: id } });
  expect(list.status).toBe(200);
  expect(await list.json()).toMatchObject({ result: { items: [{ grantId: slate.id }] } });
  const admin = await listAuthorizedAdminDownloadGrants({
    storeId: "tancommerce",
    orderId: id,
    authorize: () => true,
  });
  expect(admin).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ grantId: sand.id, available: false }),
      expect.objectContaining({ grantId: slate.id, available: true }),
    ]),
  );

  await commitDocument("order", id, {
    ...updated,
    refundLedger: { orderId: id, entries: [{ ...entry, components: undefined }] },
  });
  await expect(authorizeOwnedDownload("tancommerce", "shopper:first", slate.id)).rejects.toThrow(
    "Download is unavailable.",
  );
  await commitDocument("order", id, {
    ...updated,
    refundLedger: {
      orderId: id,
      entries: [{ ...entry, status: "provider_unknown", method: "stripe" }],
    },
  });
  await expect(authorizeOwnedDownload("tancommerce", "shopper:first", slate.id)).rejects.toThrow(
    "Download is unavailable.",
  );
}, 30_000);
