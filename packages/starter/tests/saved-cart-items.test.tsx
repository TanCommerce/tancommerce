// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { useSavedCartItems } from "../src/saved-cart-items.ts";

afterEach(() => vi.unstubAllGlobals());

it("shows account saved items only when enabled and refreshes the cart after moving a line", async () => {
  let entries: Array<{ variantId: string; productId: string; quantity: number }> = [];
  const fetcher = vi.fn(async (url: string) => {
    if (url.includes("SaveCartItemForLater")) {
      entries = [{ variantId: "blue", productId: "shirt", quantity: 2 }];
      return Response.json({ result: { updated: true } });
    }
    return Response.json({ result: entries });
  });
  vi.stubGlobal("fetch", fetcher);
  const refresh = vi.fn(async () => {});
  const { result, rerender } = renderHook(({ open }) => useSavedCartItems(open, "cart", refresh), {
    initialProps: { open: false },
  });
  expect(fetcher).not.toHaveBeenCalled();
  rerender({ open: true });
  await waitFor(() => expect(result.current.items).toEqual([]));
  await act(async () => {
    await result.current.change("save", "blue");
  });
  expect(result.current.items).toEqual(entries);
  expect(refresh).toHaveBeenCalledOnce();
  expect(fetcher).toHaveBeenCalledWith(
    "/api/cms/v1/ops/tancommerceSaveCartItemForLater",
    expect.objectContaining({ method: "POST", body: '{"variantId":"blue"}' }),
  );
});

it("hides controls when the operation is disabled or the shopper is a guest", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(null, { status: 401 })),
  );
  const { result } = renderHook(() => useSavedCartItems(true, "cart", async () => {}));
  await waitFor(() => expect(fetch).toHaveBeenCalled());
  expect(result.current.items).toBeNull();
});
