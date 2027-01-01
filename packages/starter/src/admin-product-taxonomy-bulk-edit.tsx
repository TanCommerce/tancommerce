import { useEffect, useState } from "react";
import { z } from "zod";
import { checkoutCommand } from "./checkout-client.ts";

const listResult = z.object({
  items: z.array(z.object({ id: z.string(), doc: z.record(z.string(), z.unknown()) })),
  total: z.number().int().nonnegative(),
  nextCursor: z.string().optional(),
});
const resultSchema = z.object({
  status: z.enum(["ready", "updated"]),
  token: z.hash("sha256"),
  selected: z.number().int().nonnegative(),
  changed: z.number().int().nonnegative(),
  unchanged: z.number().int().nonnegative(),
});
type Item = z.infer<typeof listResult>["items"][number];

async function listCollection(collection: string, cursor?: string) {
  const url = new URL("/api/cms/v1/ops/list", window.location.origin);
  url.searchParams.set(
    "input",
    JSON.stringify({ collection, limit: 100, ...(cursor ? { cursor } : null) }),
  );
  const response = await fetch(url, { headers: { accept: "application/json" }, cache: "no-store" });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error("CMS product list is unavailable.");
  }
  return z.object({ result: listResult }).parse(body).result;
}

async function listAllTerms(collection: string) {
  const items: Array<Item> = [];
  let cursor: string | undefined;
  do {
    const page = await listCollection(collection, cursor);
    items.push(...page.items);
    if (items.length > 5000) {
      throw new Error("The taxonomy list exceeds the supported selection size.");
    }
    cursor = page.nextCursor;
  } while (cursor);
  return items;
}

function termsFromSelection(value: HTMLSelectElement) {
  return Array.from(value.selectedOptions, (option) => option.value);
}

export function AdminProductTaxonomyBulkEdit() {
  const [products, setProducts] = useState<Array<Item>>([]);
  const [productCursor, setProductCursor] = useState<string>();
  const [productTotal, setProductTotal] = useState(0);
  const [categories, setCategories] = useState<Array<Item>>([]);
  const [brands, setBrands] = useState<Array<Item>>([]);
  const [selectedProducts, setSelectedProducts] = useState<Array<string>>([]);
  const [addCategories, setAddCategories] = useState<Array<string>>([]);
  const [removeCategories, setRemoveCategories] = useState<Array<string>>([]);
  const [addBrands, setAddBrands] = useState<Array<string>>([]);
  const [removeBrands, setRemoveBrands] = useState<Array<string>>([]);
  const [preview, setPreview] = useState<z.infer<typeof resultSchema>>();
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("Loading products and taxonomy terms.");

  useEffect(() => {
    let active = true;
    void Promise.all([
      listCollection("product"),
      listAllTerms("product_category"),
      listAllTerms("product_brand"),
    ])
      .then(([productPage, categoryItems, brandItems]) => {
        if (!active) {
          return;
        }
        setProducts(productPage.items);
        setProductCursor(productPage.nextCursor);
        setProductTotal(productPage.total);
        setCategories(categoryItems.filter((item) => item.doc.published === true));
        setBrands(brandItems.filter((item) => item.doc.published === true));
        setMessage(
          `${productPage.total} products available. Select products and taxonomy changes.`,
        );
      })
      .catch(() => {
        if (active) {
          setMessage("Product and taxonomy lists could not be loaded. Check CMS read access.");
        }
      });
    return () => {
      active = false;
    };
  }, []);

  function invalidatePreview() {
    setPreview(undefined);
    setConfirmed(false);
  }

  const hasTaxonomyChanges =
    addCategories.length + removeCategories.length + addBrands.length + removeBrands.length > 0;

  async function loadMoreProducts() {
    if (!productCursor || busy) {
      return;
    }
    setBusy(true);
    try {
      const page = await listCollection("product", productCursor);
      setProducts((current) => [...current, ...page.items]);
      setProductCursor(page.nextCursor);
    } catch {
      setMessage("More products could not be loaded.");
    } finally {
      setBusy(false);
    }
  }

  async function run(apply: boolean) {
    if (!selectedProducts.length || busy || (apply && (!preview || !confirmed))) {
      return;
    }
    setBusy(true);
    try {
      const result = await checkoutCommand(
        "tancommerceBulkEditProductTaxonomies",
        {
          productIds: selectedProducts,
          categories: { add: addCategories, remove: removeCategories },
          brands: { add: addBrands, remove: removeBrands },
          ...(apply && preview ? { applyToken: preview.token } : null),
        },
        resultSchema,
      );
      if (apply) {
        setPreview(undefined);
        setConfirmed(false);
        setMessage(`Updated ${result.changed} products. ${result.unchanged} were unchanged.`);
      } else {
        setPreview(result);
        setConfirmed(false);
        setMessage(`Preview ready for ${result.selected} products. No products were changed.`);
      }
    } catch {
      invalidatePreview();
      setMessage(
        "The bulk edit could not be confirmed. Reload products and preview the selection again.",
      );
    } finally {
      setBusy(false);
    }
  }

  function termSelect(
    id: string,
    label: string,
    items: Array<Item>,
    value: Array<string>,
    update: (next: Array<string>) => void,
  ) {
    return (
      <label>
        {label}
        <select
          id={id}
          multiple
          value={value}
          disabled={busy}
          onChange={(event) => {
            update(termsFromSelection(event.currentTarget));
            invalidatePreview();
          }}
        >
          {items.map((item) => (
            <option key={item.id} value={item.id}>
              {typeof item.doc.name === "string" ? item.doc.name : item.id}
            </option>
          ))}
        </select>
      </label>
    );
  }

  return (
    <section aria-labelledby="product-taxonomy-bulk-heading">
      <h2 id="product-taxonomy-bulk-heading">Bulk edit product categories and brands</h2>
      <p>
        Add or remove terms across selected products. Terms not included in the change are
        preserved, including assignments that differ between products.
      </p>
      <fieldset>
        <legend>Select products</legend>
        <p>{selectedProducts.length} selected across the loaded product pages.</p>
        {products.length ? (
          <ul aria-label="Products available for bulk edit">
            {products.map((product) => (
              <li key={product.id}>
                <label>
                  <input
                    type="checkbox"
                    checked={selectedProducts.includes(product.id)}
                    disabled={busy}
                    onChange={(event) => {
                      const checked = event.currentTarget.checked;
                      setSelectedProducts((current) =>
                        checked
                          ? current.includes(product.id)
                            ? current
                            : [...current, product.id]
                          : current.filter((id) => id !== product.id),
                      );
                      invalidatePreview();
                    }}
                  />
                  {typeof product.doc.title === "string" ? product.doc.title : product.id}
                  {!product.doc.published && " (draft)"}
                </label>
              </li>
            ))}
          </ul>
        ) : (
          <p>No products are available.</p>
        )}
        {productCursor ? (
          <button type="button" disabled={busy} onClick={() => void loadMoreProducts()}>
            Load more products ({products.length} of {productTotal})
          </button>
        ) : null}
      </fieldset>
      {termSelect("add-product-categories", "Add categories", categories, addCategories, (next) => {
        setAddCategories(next);
        setRemoveCategories((current) => current.filter((id) => !next.includes(id)));
      })}
      {termSelect(
        "remove-product-categories",
        "Remove categories",
        categories,
        removeCategories,
        (next) => {
          setRemoveCategories(next);
          setAddCategories((current) => current.filter((id) => !next.includes(id)));
        },
      )}
      {termSelect("add-product-brands", "Add brands", brands, addBrands, (next) => {
        setAddBrands(next);
        setRemoveBrands((current) => current.filter((id) => !next.includes(id)));
      })}
      {termSelect("remove-product-brands", "Remove brands", brands, removeBrands, (next) => {
        setRemoveBrands(next);
        setAddBrands((current) => current.filter((id) => !next.includes(id)));
      })}
      <div>
        <button
          type="button"
          disabled={busy || selectedProducts.length === 0 || !hasTaxonomyChanges}
          onClick={() => void run(false)}
        >
          {busy ? "Working…" : "Preview taxonomy changes"}
        </button>
      </div>
      {preview ? (
        <section aria-label="Product taxonomy bulk edit preview">
          <p>
            {preview.changed} products will change. {preview.unchanged} will remain unchanged. No
            product status will be changed.
          </p>
          <label>
            <input
              type="checkbox"
              checked={confirmed}
              disabled={busy}
              onChange={(event) => setConfirmed(event.currentTarget.checked)}
            />
            Confirm these category and brand assignments
          </label>
          <button type="button" disabled={busy || !confirmed} onClick={() => void run(true)}>
            Apply taxonomy changes
          </button>
        </section>
      ) : null}
      <p role="status" aria-live="polite">
        {message}
      </p>
    </section>
  );
}
