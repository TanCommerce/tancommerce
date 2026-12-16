# @tancommerce/create

## 0.1.0-alpha.6

### Patch Changes

- 2b9d933: Improve package README navigation and clarify installation and configuration guidance.

## 0.1.0-alpha.5

### Patch Changes

- 62265b0: Improve npm-facing package descriptions and setup guidance.

## 0.1.0-alpha.4

### Minor Changes

- 17ad136: Add safe external product catalog actions and prevent local checkout of external items.
- 0060bef: Add a published product tag filter to the checkout starter.

### Patch Changes

- dde99a2: Add title ordering and page navigation to the checkout starter when the installed catalog supports browsing.
- 8feedbe: Internal cleanup for CMS-aligned hygiene gates and pre-push intensity; no intentional public API change.

## 0.1.0-alpha.3

### Patch Changes

- 1781f70: Add category navigation to the checkout starter when the installed TanCommerce catalog supports published categories.
- fa375bc: Add published catalog search by product title, description, and active variant SKU, and expose it in generated storefronts.
- b472135: Pin the checkout template to the verified published TanCommerce alpha.2 after the alpha.1 checkout artifact failed the generated private-order read check.

## 0.1.0-alpha.2

### Minor Changes

- a4b5df5: Add a checkout starter option pinned to a compatible published TanCommerce alpha.

## 0.1.0-alpha.1

### Patch Changes

- 0bd0704: Enable automated alpha releases with npm trusted publishing.

## 0.1.0-alpha.0

### Minor Changes

- Introduce the TanCommerce storefront generator with catalog and checkout starters.

  Handle guest recovery links opened in an existing storefront tab and close CMS storage when the generated server shuts down.
