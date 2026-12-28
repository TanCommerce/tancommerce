import { useState } from "react";
import { ProductImage } from "./product-image.tsx";

/** Display the ordered media for one variation, falling back to the product image. */
export function VariationGallery({
  title,
  image,
  galleryImages = [],
  fallbackImage,
}: {
  title: string;
  image?: string;
  galleryImages?: Array<string>;
  fallbackImage: string | null;
}) {
  const images = [
    ...new Set([image, ...galleryImages].filter((src): src is string => Boolean(src))),
  ];
  const [selected, setSelected] = useState(0);
  const active = images[selected] ?? images[0] ?? fallbackImage;
  if (!active) {
    return null;
  }
  return (
    <div className="flex w-full flex-col gap-2">
      <ProductImage
        src={active}
        alt={title}
        className="aspect-square w-full rounded-md object-cover"
      />
      {images.length > 1 && (
        <div className="flex flex-wrap gap-2" aria-label="Variation images">
          {images.map((src, index) => (
            <button
              key={src}
              type="button"
              aria-label={`Show variation image ${index + 1}`}
              aria-pressed={index === selected}
              className="rounded border border-border p-1 focus-visible:outline"
              onClick={() => setSelected(index)}
            >
              <ProductImage src={src} alt="" width={64} className="size-12 rounded object-cover" />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
