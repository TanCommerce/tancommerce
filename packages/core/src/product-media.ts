/** Public CMS media references accepted by the product CSV boundary. */
export function isProductMediaPath(value: unknown): value is string {
  return (
    typeof value === "string" && /^\/api\/media\/[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/.test(value)
  );
}

export function parseProductMediaCsv(value: string): Array<string> | null {
  if (!value.trim()) {
    return [];
  }
  const paths = value.split(",").map((path) => path.trim());
  return paths.length <= 100 &&
    new Set(paths).size === paths.length &&
    paths.every(isProductMediaPath)
    ? paths
    : null;
}

/** Preserve the primary image followed by the ordered gallery. */
export function productMediaPaths(image: unknown, gallery: unknown): Array<string> | null {
  if (gallery === undefined || gallery === null) {
    gallery = [];
  }
  if (!Array.isArray(gallery)) {
    return null;
  }
  if (image === undefined || image === null || image === "") {
    return gallery.length ? null : [];
  }
  if (!isProductMediaPath(image)) {
    return null;
  }
  const paths = [image];
  const entries: ReadonlyArray<unknown> = gallery;
  for (const entry of entries) {
    if (
      !entry ||
      typeof entry !== "object" ||
      !("image" in entry) ||
      !isProductMediaPath(entry.image)
    ) {
      return null;
    }
    paths.push(entry.image);
  }
  return paths.length <= 100 && new Set(paths).size === paths.length ? paths : null;
}
