import { MediaImg } from "@tanstack/cms-ui-react";

export function ProductImage({
  src,
  alt,
  className,
  width = 480,
  sizes,
  priority = false,
}: {
  src: string;
  alt: string;
  className?: string;
  width?: number;
  sizes?: string;
  priority?: boolean;
}) {
  return (
    <MediaImg
      src={src}
      alt={alt}
      className={className}
      width={width}
      sizes={sizes}
      priority={priority}
    />
  );
}
