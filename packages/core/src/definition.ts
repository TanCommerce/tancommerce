/**
 * Build-safe definition entry — `tancommerce/definition`.
 * Do not import server/runtime code from this module.
 */

export {
  createTancommerceDefinition,
  tancommerceDefinition,
  TANCOMMERCE_PLUGIN_NAME,
} from "./plugin/definition.ts";

export { tancommerceCollections } from "./collections/index.ts";

export {
  digitalDownloadFileSchema,
  digitalDownloadFilesSchema,
  MAX_DIGITAL_DOWNLOAD_FILES,
} from "./download-settings.ts";

export {
  privateCommerceAccess,
  publicCatalogAccess,
  staffOnlyAccess,
  STAFF_ROLES,
} from "./access.ts";
