export function storefrontShopperListsEnabled() {
  return process.env.TANCOMMERCE_SHOPPER_LISTS === "true";
}
