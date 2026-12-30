import { isProductMediaPath } from "../../packages/core/src/product-media.ts";

function sourceUrl(value) {
  if (typeof value !== "string") {
    return false;
  }
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.hash;
  } catch {
    return false;
  }
}

/** Reviewed mappings refer to media already imported by the host. No URLs are fetched. */
export function productMediaMappings(snapshot) {
  const entries = snapshot.imageMappings ?? [];
  if (!Array.isArray(entries)) {
    throw new Error("Expected an imageMappings array.");
  }
  const mappings = new Map();
  const targets = new Set();
  for (const entry of entries) {
    if (
      !Number.isSafeInteger(entry?.sourceId) ||
      entry.sourceId <= 0 ||
      !sourceUrl(entry.sourceUrl) ||
      !isProductMediaPath(entry.targetPath) ||
      typeof (entry.sourceAlt ?? "") !== "string" ||
      (entry.sourceAlt && entry.targetAltVerified !== true) ||
      mappings.has(entry.sourceId) ||
      targets.has(entry.targetPath)
    ) {
      throw new Error("Invalid or duplicate reviewed image mapping.");
    }
    mappings.set(entry.sourceId, entry);
    targets.add(entry.targetPath);
  }
  return mappings;
}

export function productMediaCells(images, mappings) {
  if (!Array.isArray(images) || images.length > 100) {
    return null;
  }
  const positions = images.map((image) => image?.position);
  const hasPositions = positions.some((position) => position !== undefined);
  if (
    hasPositions &&
    (positions.some((position) => !Number.isSafeInteger(position) || position < 0) ||
      new Set(positions).size !== positions.length)
  ) {
    return null;
  }
  const ordered = hasPositions ? [...images].sort((a, b) => a.position - b.position) : images;
  const ids = new Set();
  const paths = [];
  for (const image of ordered) {
    const mapping = mappings.get(image?.id);
    if (
      !mapping ||
      ids.has(image.id) ||
      image.src !== mapping.sourceUrl ||
      (image.alt ?? "") !== (mapping.sourceAlt ?? "")
    ) {
      return null;
    }
    ids.add(image.id);
    paths.push(mapping.targetPath);
  }
  return paths;
}
