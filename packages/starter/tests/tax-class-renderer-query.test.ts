import { beforeEach, expect, it, vi } from "vite-plus/test";

vi.mock("@tanstack/cms-api/start", () => ({
  listDocumentSummaries: vi.fn(),
}));

import { listDocumentSummaries } from "@tanstack/cms-api/start";
import { queryTaxClassOptions } from "../src/cms.renderers.tsx";

beforeEach(() => {
  vi.mocked(listDocumentSummaries).mockReset();
});

it("queries published tax classes with their slugs and preserves page offsets", async () => {
  vi.mocked(listDocumentSummaries).mockResolvedValue({
    items: [
      {
        id: "class-document",
        collection: "tax_class",
        title: "Reduced rate",
        published: true,
        pending: false,
        values: { slug: "reduced" },
      },
      {
        id: "invalid-document",
        collection: "tax_class",
        title: "Invalid slug",
        published: true,
        pending: false,
        values: { slug: 12 },
      },
    ],
    total: 2,
  });

  const result = await queryTaxClassOptions({ limit: 20, offset: 20, search: "reduced" });

  expect(listDocumentSummaries).toHaveBeenCalledWith({
    data: {
      collection: "tax_class",
      columns: ["slug"],
      limit: 20,
      offset: 20,
      status: "published",
      search: "reduced",
    },
  });
  expect(result).toEqual({
    items: [{ name: "Reduced rate", slug: "reduced" }],
    nextOffset: 22,
    total: 2,
  });
});
