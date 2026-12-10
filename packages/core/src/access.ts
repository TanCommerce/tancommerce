import type { CollectionAccess } from "@tanstack/cms-core/definition";

export const STAFF_ROLES = ["admin", "editor"] as const;

/** The public CMS context reads published catalog documents. */
export const publicCatalogAccess = {
  create: STAFF_ROLES,
  update: STAFF_ROLES,
  delete: STAFF_ROLES,
  publish: STAFF_ROLES,
} satisfies CollectionAccess;

/** Transactional and configuration documents are private. */
export const staffOnlyAccess = {
  ...publicCatalogAccess,
  read: STAFF_ROLES,
  publish: [],
} satisfies CollectionAccess;

export const privateCommerceAccess = staffOnlyAccess;
