import type { productSocialPreview } from "./product-social-preview.ts";

type PreviewTags = ReturnType<typeof productSocialPreview>;

export function isProductGalleryMeta(tag: PreviewTags[number]) {
  return "property" in tag && (tag.property === "og:image" || tag.property === "og:image:alt");
}

/** React hoists these tags into the document head, retaining repeated Open Graph properties. */
export function ProductGalleryMeta({ tags }: { tags: PreviewTags }) {
  return tags
    .filter(isProductGalleryMeta)
    .map((tag, index) =>
      "property" in tag ? <meta key={index} property={tag.property} content={tag.content} /> : null,
    );
}
