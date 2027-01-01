// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import { AdminProductTaxonomyBulkEdit } from "../src/admin-product-taxonomy-bulk-edit.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("keeps selections across pages and requires a preview confirmation before applying", async () => {
  const requests: Array<{ url: URL; body?: unknown }> = [];
  const fetcher = vi.fn(async (request: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(request), "https://store.example.test");
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    requests.push({ url, body });
    if (url.pathname.endsWith("/ops/list")) {
      const input = z
        .object({ collection: z.string(), cursor: z.string().optional() })
        .parse(JSON.parse(url.searchParams.get("input") ?? "{}"));
      const result =
        input.collection === "product"
          ? input.cursor
            ? {
                items: [{ id: "product-two", doc: { title: "Product two", published: false } }],
                total: 2,
              }
            : {
                items: [{ id: "product-one", doc: { title: "Product one", published: true } }],
                total: 2,
                nextCursor: "next-products",
              }
          : {
              items: [{ id: "category-one", doc: { name: "Category one", published: true } }],
              total: 1,
            };
      return Response.json({ result });
    }
    if (url.pathname.endsWith("/tancommerceBulkEditProductTaxonomies")) {
      const apply = z.object({ applyToken: z.hash("sha256").optional() }).parse(body).applyToken;
      return Response.json({
        result: {
          status: apply ? "updated" : "ready",
          token: "a".repeat(64),
          selected: 2,
          changed: 2,
          unchanged: 0,
        },
      });
    }
    return new Response(null, { status: 404 });
  });
  vi.stubGlobal("fetch", fetcher);
  render(<AdminProductTaxonomyBulkEdit />);

  await screen.findByLabelText("Product one");
  fireEvent.click(screen.getByLabelText("Product one"));
  fireEvent.click(screen.getByRole("button", { name: /Load more products/ }));
  await screen.findByLabelText(/Product two/);
  fireEvent.click(screen.getByLabelText(/Product two/));
  fireEvent.change(screen.getByLabelText("Add categories"), {
    target: { value: ["category-one"] },
  });
  fireEvent.click(screen.getByRole("button", { name: "Preview taxonomy changes" }));
  await waitFor(() =>
    expect(screen.getByRole("status").textContent).toContain("No products were changed"),
  );
  expect(
    screen.getByRole("button", { name: "Apply taxonomy changes" }).getAttribute("disabled"),
  ).not.toBeNull();

  fireEvent.click(screen.getByLabelText("Confirm these category and brand assignments"));
  fireEvent.click(screen.getByRole("button", { name: "Apply taxonomy changes" }));
  await waitFor(() =>
    expect(screen.getByRole("status").textContent).toContain("Updated 2 products"),
  );

  const operations = requests.filter(({ url }) =>
    url.pathname.endsWith("/tancommerceBulkEditProductTaxonomies"),
  );
  expect(operations).toHaveLength(2);
  expect(operations[0]?.body).toMatchObject({
    productIds: ["product-one", "product-two"],
    categories: { add: ["category-one"], remove: [] },
  });
  expect(operations[1]?.body).toMatchObject({ applyToken: "a".repeat(64) });
});
