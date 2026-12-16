# @tancommerce/min-max-quantity

## 0.1.0-alpha.4

### Patch Changes

- 2b9d933: Improve package README navigation and clarify installation and configuration guidance.
- Updated dependencies [2b9d933]
  - tancommerce@0.1.0-alpha.11

## 0.1.0-alpha.3

### Patch Changes

- 62265b0: Improve npm-facing package descriptions and setup guidance.
- Updated dependencies [62265b0]
- Updated dependencies [dcda2a0]
- Updated dependencies [0eb4df4]
  - tancommerce@0.1.0-alpha.8

## 0.1.0-alpha.2

### Minor Changes

- de458dd: Redact raw variant fields from generic public CMS reads; use the catalog projection for shopper-visible variant data. Published variant IDs remain visible under the pinned CMS public-read behavior.
  
  Update the quantity-rule extension to resolve public variants safely when raw fields are protected. The core and extension releases must be coordinated for stores using the public quantity-rule operation.

### Patch Changes

- Updated dependencies [7d5ae81]
- Updated dependencies [50bd4b9]
- Updated dependencies [17ad136]
- Updated dependencies [b38dd97]
- Updated dependencies [8feedbe]
- Updated dependencies [de458dd]
- Updated dependencies [7bd21fd]
- Updated dependencies [35c8a1c]
  - tancommerce@0.1.0-alpha.4

## 0.1.0-alpha.1

### Patch Changes

- 0bd0704: Enable automated alpha releases with npm trusted publishing.

## 0.1.0-alpha.0

### Minor Changes

- Add optional product and variant quantity rules, with checkout validation and transaction coordination for concurrent rule changes.
