import { listDocumentSummaries } from "@tanstack/cms-api/start";
import { defineRenderers } from "@tanstack/cms-ui-react";
import { createTaxClassInput } from "tancommerce/admin";
import type { TaxClassOptionLoader } from "tancommerce/admin";
import { PrivateDownloadFilesInput } from "./private-download-files-input.tsx";
import { ProductAddOnFieldsInput } from "./product-add-on-fields-input.tsx";
import { ProductBundleComponentsInput } from "./product-bundle-components-input.tsx";
import type { BundleCatalogOptions } from "./product-bundle-components-input.tsx";
import type { FieldInputProps } from "@tanstack/cms-core";
import { loadCartProducts } from "./cart-products.functions.ts";

export const queryTaxClassOptions: TaxClassOptionLoader = async ({ limit, offset, search }) => {
  const result = await listDocumentSummaries({
    data: {
      collection: "tax_class",
      columns: ["slug"],
      limit,
      offset,
      status: "published",
      ...(search ? { search } : null),
    },
  });

  return {
    items: result.items.flatMap((item) => {
      const slug = item.values?.slug;
      return typeof slug === "string" && slug !== "" ? [{ name: item.title, slug }] : [];
    }),
    nextOffset: offset + result.items.length,
    total: result.total,
  };
};

export const bundleCatalogOptions: BundleCatalogOptions = {
  async search(search) {
    const result = await listDocumentSummaries({
      data: {
        collection: "product",
        columns: ["productType"],
        status: "published",
        limit: 50,
        offset: 0,
        ...(search ? { search } : null),
      },
    });
    return result.items
      .filter(
        (item) => item.values?.productType === "simple" || item.values?.productType === "variable",
      )
      .map(({ id, title }) => ({ id, title }));
  },
  async variants(productId) {
    const products = await loadCartProducts({ data: { ids: [productId] } });
    return products.find(({ id }) => id === productId)?.variants ?? [];
  },
};

function BundleComponentsRenderer(props: FieldInputProps) {
  return <ProductBundleComponentsInput {...props} catalog={bundleCatalogOptions} />;
}

const taxClassInput = createTaxClassInput(queryTaxClassOptions);

export const renderers = defineRenderers({
  inputs: {
    taxClass: taxClassInput,
    privateDownloadFiles: PrivateDownloadFilesInput,
    productAddOnFields: ProductAddOnFieldsInput,
    productBundleComponents: BundleComponentsRenderer,
  },
});
