import { afterEach, expect, it, vi } from "vite-plus/test";
import { exportMatchingOrderSummaries } from "../src/admin-order-filtered-export.ts";

const header = "Order number,Order status\r\n";

afterEach(() => vi.unstubAllGlobals());

it("exports all matching pages with the same filters and one CSV header", async () => {
  const requests: Array<{ url: string; body?: string }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, options?: RequestInit) => {
      requests.push({
        url,
        ...(typeof options?.body === "string" ? { body: options.body } : null),
      });
      if (url.includes("tancommerceListAdminOrders")) {
        const input = JSON.parse(
          new URL(url, "https://store.example").searchParams.get("input") ?? "{}",
        );
        return Response.json({
          result: input.cursor
            ? { items: [{ orderId: "b" }], nextCursor: null }
            : { items: [{ orderId: "a" }], nextCursor: "cursor-a" },
        });
      }
      const body =
        options?.body === JSON.stringify({ orderIds: ["a"] }) ? '"A\r\nB",paid\r\n' : "C,paid\r\n";
      return Response.json({ result: { csv: header + body, count: 1 } });
    }),
  );
  const result = await exportMatchingOrderSummaries({
    status: "paid",
    currency: "USD",
    search: "mug",
  });
  expect(result).toEqual({ csv: header + '"A\r\nB",paid\r\nC,paid\r\n', count: 2 });
  const discovery = requests.filter(({ url }) => url.includes("tancommerceListAdminOrders"));
  expect(discovery).toHaveLength(2);
  expect(
    JSON.parse(
      new URL(discovery[1].url, "https://store.example").searchParams.get("input") ?? "{}",
    ),
  ).toEqual({
    status: "paid",
    currency: "USD",
    search: "mug",
    cursor: "cursor-a",
    limit: 50,
  });
  expect(requests.flatMap(({ body }) => (body ? [body] : []))).toEqual([
    '{"orderIds":["a"]}',
    '{"orderIds":["b"]}',
  ]);
});

it("fails the whole export if a later grant is denied", async () => {
  let page = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.includes("tancommerceListAdminOrders")) {
        page++;
        return Response.json({
          result: {
            items: [{ orderId: page === 1 ? "a" : "b" }],
            nextCursor: page === 1 ? "next" : null,
          },
        });
      }
      return page === 1
        ? Response.json({ result: { csv: header + "A,paid\r\n", count: 1 } })
        : new Response(null, { status: 403 });
    }),
  );
  await expect(exportMatchingOrderSummaries({})).rejects.toThrow("denied");
});

it("rejects repeated cursors, duplicate orders and incomplete exports", async () => {
  const fetcher = vi.fn(async (url: string) =>
    url.includes("tancommerceListAdminOrders")
      ? Response.json({ result: { items: [{ orderId: "a" }], nextCursor: "again" } })
      : Response.json({ result: { csv: header + "A,paid\r\n", count: 1 } }),
  );
  vi.stubGlobal("fetch", fetcher);
  await expect(exportMatchingOrderSummaries({})).rejects.toThrow("duplicate");
  fetcher.mockImplementation(async (url: string) =>
    url.includes("tancommerceListAdminOrders")
      ? Response.json({ result: { items: [{ orderId: "a" }], nextCursor: null } })
      : Response.json({ result: { csv: header, count: 0 } }),
  );
  await expect(exportMatchingOrderSummaries({})).rejects.toThrow("incomplete");
});

it("stops at the row ceiling without returning partial CSV", async () => {
  let page = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.includes("tancommerceListAdminOrders")) {
        page++;
        return Response.json({
          result: {
            items: Array.from({ length: 50 }, (_, index) => ({ orderId: `${page}-${index}` })),
            nextCursor: String(page),
          },
        });
      }
      return Response.json({ result: { csv: header + "row\r\n".repeat(50), count: 50 } });
    }),
  );
  await expect(exportMatchingOrderSummaries({})).rejects.toThrow("limit");
  expect(page).toBe(100);
});

it("uses the line export for each matching page", async () => {
  const fetcher = vi.fn(async (url: string) =>
    url.includes("tancommerceListAdminOrders")
      ? Response.json({ result: { items: [{ orderId: "a" }], nextCursor: null } })
      : Response.json({
          result: { csv: "Order number,Variant ID\r\nA,sand\r\n", count: 1, rowCount: 1 },
        }),
  );
  vi.stubGlobal("fetch", fetcher);
  expect(await exportMatchingOrderSummaries({ status: "paid" }, "lines")).toEqual({
    csv: "Order number,Variant ID\r\nA,sand\r\n",
    count: 1,
  });
  expect(fetcher).toHaveBeenLastCalledWith(
    "/api/cms/v1/ops/tancommerceExportAdminOrderLines",
    expect.objectContaining({ method: "POST", body: JSON.stringify({ orderIds: ["a"] }) }),
  );
});

it("rejects line exports without a row count or above the line limit", async () => {
  const fetcher = vi.fn(async (url: string) =>
    url.includes("tancommerceListAdminOrders")
      ? Response.json({ result: { items: [{ orderId: "a" }], nextCursor: null } })
      : Response.json({ result: { csv: header + "A,paid\r\n", count: 1 } }),
  );
  vi.stubGlobal("fetch", fetcher);
  await expect(exportMatchingOrderSummaries({}, "lines")).rejects.toThrow("incomplete");
  fetcher.mockImplementation(async (url: string) =>
    url.includes("tancommerceListAdminOrders")
      ? Response.json({ result: { items: [{ orderId: "a" }], nextCursor: null } })
      : Response.json({ result: { csv: header + "A,paid\r\n", count: 1, rowCount: 50_001 } }),
  );
  await expect(exportMatchingOrderSummaries({}, "lines")).rejects.toThrow("limit");
});
