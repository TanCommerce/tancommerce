import { createFileRoute, notFound, useRouter } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { useState } from "react";
import type { FormEvent } from "react";
import { z } from "zod";
import { checkoutCommand, privateHeaders } from "../checkout-client.ts";
import { cartSchema } from "../cart-collection.ts";
import { cmsCheckoutRequest } from "../checkout-host.ts";
import { getShopperIdentity } from "../shopper-session.ts";
import { StoreShell } from "../store-shell.tsx";
import { GuestProductLists } from "../guest-product-lists.tsx";
import type { GuestProductList } from "../guest-product-lists.ts";
import { SavedProductBatch } from "../saved-product-batch.tsx";
import type { SavedBatchSelection } from "../saved-product-batch.tsx";
import { SavedProductOptions } from "../saved-product-options.tsx";

const listSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  productIds: z.array(z.string()),
  selections: z
    .array(z.object({ productId: z.string(), attributeTermIds: z.array(z.string()) }))
    .optional(),
});
const load = createServerFn({ method: "GET" }).handler(async () => {
  const { storefrontShopperListsEnabled } = await import("../shopper-list-settings.server.ts");
  if (!storefrontShopperListsEnabled()) {
    return { status: "disabled" as const, lists: [] };
  }
  const request = getRequest();
  try {
    const identity = await getShopperIdentity(request);
    if (identity?.kind !== "account") {
      return { status: "account-required" as const, lists: [] };
    }
    const response = await cmsCheckoutRequest(request, "tancommerceGetMyProductLists", {});
    if (!response.ok) {
      return { status: "unavailable" as const, lists: [] };
    }
    const body: unknown = await response.json();
    return {
      status: "ready" as const,
      lists: z.object({ result: z.array(listSchema) }).parse(body).result,
    };
  } catch {
    return { status: "unavailable" as const, lists: [] };
  }
});

export const Route = createFileRoute("/account/lists")({
  validateSearch: z.object({ product: z.string().min(1).max(200).optional() }),
  loader: async () => {
    const result = await load();
    if (result.status === "disabled") {
      // oxlint-disable-next-line typescript/only-throw-error -- Router uses this signal for 404s.
      throw notFound();
    }
    return result;
  },
  headers: () => privateHeaders,
  head: () => ({
    meta: [{ title: "Saved products · TanCommerce" }, { name: "referrer", content: "no-referrer" }],
  }),
  component: SavedProducts,
});

function SavedProducts() {
  const { status, lists } = Route.useLoaderData();
  const { product } = Route.useSearch();
  const router = useRouter();
  const [name, setName] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameName, setRenameName] = useState("");

  async function importGuestList(list: GuestProductList) {
    try {
      await checkoutCommand(
        "tancommerceSaveMyProductList",
        { name: list.name, productIds: list.productIds },
        listSchema,
      );
      setMessage("Browser list copied to your account.");
    } catch {
      setMessage("The list could not be confirmed. Check your account lists before retrying.");
      return false;
    }
    try {
      await router.invalidate();
    } catch {
      setMessage("Browser list copied. Reload to see your account lists.");
    }
    return true;
  }

  async function addToCart(listId: string, productId: string, attributeTermIds?: Array<string>) {
    setBusy(true);
    try {
      await checkoutCommand(
        "tancommerceAddSavedSelectionsToCart",
        {
          listId,
          move: true,
          selections: [{ productId, ...(attributeTermIds ? { attributeTermIds } : null) }],
        },
        cartSchema,
      );
      setMessage("Product moved to your cart.");
      await router.invalidate();
    } catch {
      setMessage(
        "This product could not be added. Open its product page to check availability or choose options.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function saveSelection(
    listId: string,
    productId: string,
    attributeTermIds: Array<string> | null,
    remove = false,
  ) {
    setBusy(true);
    try {
      await checkoutCommand(
        "tancommerceSetMySavedProductSelection",
        { listId, productId, attributeTermIds, remove },
        z.object({ updated: z.literal(true) }),
      );
      setMessage("Saved variation updated.");
      await router.invalidate();
    } catch {
      setMessage("The saved variation could not be updated. Check its options and try again.");
    } finally {
      setBusy(false);
    }
  }

  async function addListToCart(listId: string, selections: Array<SavedBatchSelection>) {
    setBusy(true);
    try {
      await checkoutCommand(
        "tancommerceAddSavedSelectionsToCart",
        { listId, selections, move: true },
        cartSchema,
      );
      setMessage("Products moved to your cart.");
      await router.invalidate();
    } catch {
      setMessage("The cart update could not be confirmed. Check your cart before retrying.");
    } finally {
      setBusy(false);
    }
  }

  async function rename(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!renamingId) {
      return;
    }
    setBusy(true);
    try {
      await checkoutCommand(
        "tancommerceRenameMyProductList",
        { id: renamingId, name: renameName },
        z.object({ renamed: z.literal(true) }),
      );
      setRenamingId(null);
      setMessage("List renamed.");
      await router.invalidate();
    } catch {
      setMessage("The list could not be renamed.");
    } finally {
      setBusy(false);
    }
  }

  async function update(input: { id?: string; name: string; productIds: Array<string> }) {
    setBusy(true);
    try {
      await checkoutCommand(
        "tancommerceSaveMyProductList",
        { id: input.id, name: input.name, productIds: input.productIds },
        listSchema,
      );
      setName("");
      setMessage("List saved.");
      if (product) {
        await router.navigate({ to: "/account/lists", search: {} });
      }
      await router.invalidate();
    } catch {
      setMessage(
        "The list could not be saved. Check that the products are available and try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string) {
    setBusy(true);
    try {
      await checkoutCommand(
        "tancommerceDeleteMyProductList",
        { id },
        z.object({ deleted: z.literal(true) }),
      );
      setMessage("List deleted.");
      await router.invalidate();
    } catch {
      setMessage("The list could not be deleted.");
    } finally {
      setBusy(false);
    }
  }

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void update({ name, productIds: product ? [product] : [] });
  }

  return (
    <StoreShell>
      <main className="mx-auto flex w-full max-w-3xl flex-col gap-5 py-10">
        <h1 className="text-3xl font-semibold">Saved products</h1>
        {status === "account-required" ? (
          <>
            <p>Sign in through the host to sync saved products with your account.</p>
            <GuestProductLists product={product} />
          </>
        ) : status === "unavailable" ? (
          <p role="status">Saved products are unavailable.</p>
        ) : (
          <>
            <GuestProductLists onImport={importGuestList} />
            {product && <p>Choose a list for the selected product, or create a new list.</p>}
            <form onSubmit={create} className="flex flex-wrap items-center gap-3">
              <label htmlFor="list-name">New list name</label>
              <input
                id="list-name"
                value={name}
                maxLength={100}
                required
                disabled={busy}
                onChange={(event) => setName(event.currentTarget.value)}
                className="rounded-md border border-input bg-background px-3 py-2 text-foreground"
              />
              <button disabled={busy} type="submit">
                Create list
              </button>
            </form>
            {lists.map((list) => (
              <section
                key={list.id}
                className="flex flex-col gap-3 rounded-lg border border-border p-4"
              >
                <h2 className="text-xl font-semibold">{list.name}</h2>
                {renamingId === list.id ? (
                  <form
                    onSubmit={(event) => void rename(event)}
                    className="flex flex-wrap items-center gap-3"
                  >
                    <label htmlFor={"rename-" + list.id}>List name</label>
                    <input
                      id={"rename-" + list.id}
                      value={renameName}
                      maxLength={100}
                      required
                      disabled={busy}
                      onChange={(event) => setRenameName(event.currentTarget.value)}
                      className="rounded-md border border-input bg-background px-3 py-2 text-foreground"
                    />
                    <button type="submit" disabled={busy}>
                      Save name
                    </button>
                    <button type="button" disabled={busy} onClick={() => setRenamingId(null)}>
                      Cancel
                    </button>
                  </form>
                ) : (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setRenameName(list.name);
                      setRenamingId(list.id);
                    }}
                  >
                    Rename list
                  </button>
                )}
                {product && !list.productIds.includes(product) && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void update({ ...list, productIds: [...list.productIds, product] })
                    }
                  >
                    Add selected product
                  </button>
                )}
                {list.productIds.length > 0 && (
                  <SavedProductBatch
                    key={JSON.stringify([list.productIds, list.selections])}
                    productIds={list.productIds}
                    savedSelections={list.selections}
                    disabled={busy}
                    onAdd={(selections) => addListToCart(list.id, selections)}
                  />
                )}
                <ul className="flex flex-col gap-2">
                  {list.productIds.map((id) => (
                    <li key={id} className="flex items-center gap-3">
                      <a href={"/products/" + encodeURIComponent(id)}>{id}</a>
                      {!list.selections?.some((entry) => entry.productId === id) && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void addToCart(list.id, id)}
                        >
                          Move to cart
                        </button>
                      )}
                      <SavedProductOptions
                        productId={id}
                        disabled={busy}
                        actionLabel="Save variation"
                        selectedTerms={
                          list.selections?.find((entry) => entry.productId === id)?.attributeTermIds
                        }
                        onAdd={(terms) => saveSelection(list.id, id, terms)}
                      />
                      {list.selections
                        ?.filter((entry) => entry.productId === id)
                        .map(({ attributeTermIds }) => (
                          <div key={JSON.stringify(attributeTermIds)}>
                            <span>{attributeTermIds.join(", ")}</span>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void addToCart(list.id, id, attributeTermIds)}
                            >
                              Move saved variation to cart
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                void saveSelection(list.id, id, attributeTermIds, true)
                              }
                            >
                              Remove saved variation
                            </button>
                          </div>
                        ))}
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void update({
                            ...list,
                            productIds: list.productIds.filter((entry) => entry !== id),
                          })
                        }
                      >
                        Remove
                      </button>
                    </li>
                  ))}
                </ul>
                <button type="button" disabled={busy} onClick={() => void remove(list.id)}>
                  Delete list
                </button>
              </section>
            ))}
            <p role="status" aria-live="polite">
              {message}
            </p>
          </>
        )}
      </main>
    </StoreShell>
  );
}
