import { expect, it } from "vite-plus/test";
import { buildDownloadReport } from "../src/download-report.ts";

const event = (
  eventId: string,
  authorizedAt: string,
  downloadNumber = 1,
  productTitle?: string,
) => ({
  eventId,
  orderId: `checkout-${eventId}`,
  productId: "product-manual",
  ...(productTitle ? { productTitle } : null),
  variantId: "variant-manual",
  fileName: "Guide.pdf",
  downloadNumber,
  authorizedAt,
});

it("filters report totals and rows by case-insensitive product-title search", () => {
  const report = buildDownloadReport({
    startDate: "2026-03-08",
    endDate: "2026-03-08",
    timeZone: "UTC",
    productSearch: "manual",
    events: [
      event("manual-one", "2026-03-08T12:00:00.000Z", 1, "Owner Manual"),
      event("manual-two", "2026-03-08T13:00:00.000Z", 2, "Setup manual"),
      event("other", "2026-03-08T14:00:00.000Z", 1, "Product guide"),
    ],
  });

  expect(report).toMatchObject({
    productSearch: "manual",
    downloadAuthorizations: 2,
    byDate: [{ date: "2026-03-08", downloadAuthorizations: 2 }],
    items: [
      { eventId: "manual-two", productTitle: "Setup manual" },
      { eventId: "manual-one", productTitle: "Owner Manual" },
    ],
  });
});

it("filters report totals, daily buckets, and rows by exact order ID", () => {
  const report = buildDownloadReport({
    startDate: "2026-03-08",
    endDate: "2026-03-08",
    timeZone: "UTC",
    orderId: "order-selected",
    productSearch: "manual",
    events: [
      {
        ...event("selected-one", "2026-03-08T12:00:00.000Z", 1, "Owner Manual"),
        orderId: "order-selected",
      },
      {
        ...event("selected-two", "2026-03-08T13:00:00.000Z", 2, "Setup manual"),
        orderId: "order-selected",
      },
      {
        ...event("other-order", "2026-03-08T14:00:00.000Z", 1, "Owner Manual"),
        orderId: "order-other",
      },
    ],
  });

  expect(report).toMatchObject({
    orderId: "order-selected",
    productSearch: "manual",
    downloadAuthorizations: 2,
    byDate: [{ date: "2026-03-08", downloadAuthorizations: 2 }],
    items: [{ orderId: "order-selected" }, { orderId: "order-selected" }],
  });
});

it("matches any or all of the active order and product filters", () => {
  const events = [
    { ...event("both", "2026-03-08T12:00:00.000Z", 1, "Owner Manual"), orderId: "selected" },
    { ...event("order-only", "2026-03-08T13:00:00.000Z", 1, "Product Guide"), orderId: "selected" },
    { ...event("product-only", "2026-03-08T14:00:00.000Z", 1, "Setup Manual"), orderId: "other" },
    { ...event("neither", "2026-03-08T15:00:00.000Z", 1, "Product Guide"), orderId: "other" },
  ];
  const input = {
    startDate: "2026-03-08",
    endDate: "2026-03-08",
    timeZone: "UTC",
    orderId: "selected",
    productSearch: "manual",
    events,
  };

  const all = buildDownloadReport(input);
  const any = buildDownloadReport({ ...input, filterMatch: "any" });

  expect(all.items.map(({ eventId }) => eventId)).toEqual(["both"]);
  expect(any).toMatchObject({ filterMatch: "any", downloadAuthorizations: 3 });
  expect(any.items.map(({ eventId }) => eventId)).toEqual(["product-only", "order-only", "both"]);
  expect(any.byDate).toEqual([{ date: "2026-03-08", downloadAuthorizations: 3 }]);
  expect(any.byHour).toEqual([
    { hour: 12, downloadAuthorizations: 1 },
    { hour: 13, downloadAuthorizations: 1 },
    { hour: 14, downloadAuthorizations: 1 },
  ]);
});

it("does not include hourly totals for a multi-day range", () => {
  const report = buildDownloadReport({
    startDate: "2026-03-08",
    endDate: "2026-03-09",
    timeZone: "UTC",
    events: [event("event-1", "2026-03-08T12:00:00.000Z")],
  });

  expect(report).not.toHaveProperty("byHour");
});

it("combines repeated fall-back wall-clock hours in the store-local hourly total", () => {
  const report = buildDownloadReport({
    startDate: "2026-11-01",
    endDate: "2026-11-01",
    timeZone: "America/New_York",
    events: [
      event("before-fall-back", "2026-11-01T05:30:00.000Z"),
      event("after-fall-back", "2026-11-01T06:30:00.000Z"),
    ],
  });

  expect(report.byHour).toEqual([{ hour: 1, downloadAuthorizations: 2 }]);
});

it("matches exact display order numbers together with internal ID and product filters", () => {
  const events = [
    {
      ...event("all", "2026-03-08T12:00:00.000Z", 1, "Owner Manual"),
      orderId: "internal-one",
      orderNumber: "TC-100",
    },
    {
      ...event("id-only", "2026-03-08T13:00:00.000Z", 1, "Product Guide"),
      orderId: "internal-one",
      orderNumber: "TC-200",
    },
    {
      ...event("number-only", "2026-03-08T14:00:00.000Z", 1, "Product Guide"),
      orderId: "internal-two",
      orderNumber: "TC-100",
    },
    {
      ...event("product-only", "2026-03-08T15:00:00.000Z", 1, "Setup Manual"),
      orderId: "internal-two",
      orderNumber: "TC-200",
    },
    {
      ...event("neither", "2026-03-08T16:00:00.000Z", 1, "Product Guide"),
      orderId: "internal-three",
      orderNumber: "TC-300",
    },
  ];
  const input = {
    startDate: "2026-03-08",
    endDate: "2026-03-08",
    timeZone: "UTC",
    orderId: "internal-one",
    orderNumber: " tc-100 ",
    productSearch: "manual",
    events,
  };

  const all = buildDownloadReport(input);
  const any = buildDownloadReport({ ...input, filterMatch: "any" });

  expect(all).toMatchObject({ orderNumber: "tc-100", downloadAuthorizations: 1 });
  expect(all.items.map(({ eventId }) => eventId)).toEqual(["all"]);
  expect(any.items.map(({ eventId }) => eventId)).toEqual([
    "product-only",
    "number-only",
    "id-only",
    "all",
  ]);
});

it("matches customer email searches case-insensitively without returning the matched email", () => {
  const report = buildDownloadReport({
    startDate: "2026-03-08",
    endDate: "2026-03-08",
    timeZone: "UTC",
    customerEmailSearch: "  BUYER+  ",
    events: [
      { ...event("match", "2026-03-08T12:00:00.000Z"), customerEmail: "Buyer+one@example.test" },
      { ...event("other", "2026-03-08T13:00:00.000Z"), customerEmail: "other@example.test" },
      event("missing", "2026-03-08T14:00:00.000Z"),
    ],
  });

  expect(report).toMatchObject({
    customerEmailSearch: "BUYER+",
    downloadAuthorizations: 1,
    items: [{ eventId: "match" }],
  });
  expect(report.items[0]).not.toHaveProperty("customerEmail");
});

it("leaves single-filter and unfiltered results unchanged by the matching mode", () => {
  const events = [
    event("match", "2026-03-08T12:00:00.000Z", 1, "Owner Manual"),
    event("other", "2026-03-08T13:00:00.000Z", 1, "Product Guide"),
  ];
  const input = {
    startDate: "2026-03-08",
    endDate: "2026-03-08",
    timeZone: "UTC",
    events,
  };

  expect(
    buildDownloadReport({ ...input, productSearch: "manual" }).items.map(({ eventId }) => eventId),
  ).toEqual(
    buildDownloadReport({ ...input, productSearch: "manual", filterMatch: "any" }).items.map(
      ({ eventId }) => eventId,
    ),
  );
  expect(buildDownloadReport(input).items.map(({ eventId }) => eventId)).toEqual(
    buildDownloadReport({ ...input, filterMatch: "any" }).items.map(({ eventId }) => eventId),
  );
});

it("sorts product-title rows in both directions with stable pagination", () => {
  const events = [
    { ...event("alpha", "2026-03-08T12:00:00.000Z", 1, "Alpha guide"), productId: "alpha" },
    { ...event("mug-late", "2026-03-08T14:00:00.000Z", 2, "Mug"), productId: "mug" },
    { ...event("zulu", "2026-03-08T13:00:00.000Z", 1, "Zulu"), productId: "zulu" },
    { ...event("mug-early", "2026-03-08T12:00:00.000Z", 1, "Mug"), productId: "mug" },
    { ...event("deleted", "2026-03-08T15:00:00.000Z"), productId: "deleted" },
  ];
  const firstPage = buildDownloadReport({
    startDate: "2026-03-08",
    endDate: "2026-03-08",
    timeZone: "UTC",
    events,
    sortBy: "productTitle",
    direction: "asc",
    limit: 3,
  });
  const secondPage = buildDownloadReport({
    startDate: "2026-03-08",
    endDate: "2026-03-08",
    timeZone: "UTC",
    events,
    sortBy: "productTitle",
    direction: "asc",
    cursor: firstPage.nextCursor ?? undefined,
    limit: 3,
  });
  const descending = buildDownloadReport({
    startDate: "2026-03-08",
    endDate: "2026-03-08",
    timeZone: "UTC",
    events,
    sortBy: "productTitle",
    direction: "desc",
  });

  expect(firstPage).toMatchObject({ sortBy: "productTitle", direction: "asc", nextCursor: "3" });
  expect(firstPage.items.map(({ eventId }) => eventId)).toEqual(["alpha", "mug-late", "mug-early"]);
  expect(secondPage.items.map(({ eventId }) => eventId)).toEqual(["zulu", "deleted"]);
  expect(descending.items.map(({ eventId }) => eventId)).toEqual([
    "zulu",
    "mug-late",
    "mug-early",
    "alpha",
    "deleted",
  ]);
});

it("counts each file authorization by store-local date and pages newest events first", () => {
  const report = buildDownloadReport({
    startDate: "2026-03-08",
    endDate: "2026-03-08",
    timeZone: "America/New_York",
    cursor: "0",
    limit: 2,
    events: [
      event("event-1", "2026-03-08T06:59:59.999Z", 1),
      event("event-2", "2026-03-08T07:00:00.000Z", 2),
      event("event-3", "2026-03-09T03:59:59.999Z", 3),
    ],
  });

  expect(report).toEqual({
    startDate: "2026-03-08",
    endDate: "2026-03-08",
    timeZone: "America/New_York",
    sortBy: "date",
    direction: "desc",
    filterMatch: "all",
    dateBasis: "download_authorization",
    downloadAuthorizations: 3,
    byDate: [{ date: "2026-03-08", downloadAuthorizations: 3 }],
    byHour: [
      { hour: 1, downloadAuthorizations: 1 },
      { hour: 3, downloadAuthorizations: 1 },
      { hour: 23, downloadAuthorizations: 1 },
    ],
    items: [
      {
        eventId: "event-3",
        orderId: "checkout-event-3",
        productId: "product-manual",
        variantId: "variant-manual",
        fileName: "Guide.pdf",
        downloadNumber: 3,
        authorizedAt: "2026-03-09T03:59:59.999Z",
      },
      {
        eventId: "event-2",
        orderId: "checkout-event-2",
        productId: "product-manual",
        variantId: "variant-manual",
        fileName: "Guide.pdf",
        downloadNumber: 2,
        authorizedAt: "2026-03-08T07:00:00.000Z",
      },
    ],
    nextCursor: "2",
  });
});

it("rejects invalid date ranges, time zones, timestamps, and duplicate event identifiers", () => {
  const valid = {
    startDate: "2026-03-08",
    endDate: "2026-03-08",
    timeZone: "UTC",
    events: [] as Array<ReturnType<typeof event>>,
  };

  expect(() => buildDownloadReport({ ...valid, startDate: "2026-03-09" })).toThrow(
    "date range is invalid",
  );
  expect(() => buildDownloadReport({ ...valid, timeZone: "Invalid/Zone" })).toThrow(
    "date range is invalid",
  );
  expect(() => buildDownloadReport({ ...valid, orderId: "  order-id  " })).toThrow(
    "order ID is invalid",
  );
  expect(() => buildDownloadReport({ ...valid, orderNumber: "   " })).toThrow(
    "order number is invalid",
  );
  expect(() => buildDownloadReport({ ...valid, customerEmailSearch: "   " })).toThrow(
    "customer email search is invalid",
  );
  expect(() => buildDownloadReport({ ...valid, customerEmailSearch: "x".repeat(255) })).toThrow(
    "customer email search is invalid",
  );
  expect(() =>
    buildDownloadReport({
      ...valid,
      events: [
        event("duplicate", "2026-03-08T12:00:00.000Z"),
        event("duplicate", "2026-03-08T13:00:00.000Z"),
      ],
    }),
  ).toThrow("duplicate event");
  expect(() =>
    buildDownloadReport({ ...valid, events: [event("invalid-time", "not-a-date")] }),
  ).toThrow("report data is malformed");
  expect(() =>
    buildDownloadReport({
      ...valid,
      cursor: "-1",
      events: [event("event-1", "2026-03-08T12:00:00.000Z")],
    }),
  ).toThrow("cursor is invalid");
});
