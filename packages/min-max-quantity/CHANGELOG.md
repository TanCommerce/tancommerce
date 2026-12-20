# @tancommerce/min-max-quantity

## 0.1.0-alpha.6

### Minor Changes

- 98768b3: Add server-validated order merchandise-value minimums and maximums in an explicitly configured currency.

### Patch Changes

- Updated dependencies [ebaf14c]
- Updated dependencies [8edd695]
- Updated dependencies [77361dd]
- Updated dependencies [a88bc68]
- Updated dependencies [a7fa6b5]
- Updated dependencies [43876ae]
- Updated dependencies [6bf4858]
- Updated dependencies [0e97b9b]
- Updated dependencies [11bd273]
- Updated dependencies [313b230]
  - tancommerce@0.1.0-alpha.15

## 0.1.0-alpha.5

### Minor Changes

- 6ab0a40: Support quantity rules that aggregate selected variants of a variable product.
- 076a8b3: Add server-enforced category quantity rules with product exclusions and category constraints for public variant displays.
- f806671: Support checkout order item-count limits and product exclusions from those limits.

### Patch Changes

- Updated dependencies [e67599e]
- Updated dependencies [e0884f3]
- Updated dependencies [54ad61c]
- Updated dependencies [70da9ba]
- Updated dependencies [b18f162]
- Updated dependencies [ea0f31e]
- Updated dependencies [e466753]
- Updated dependencies [6313a1e]
- Updated dependencies [708b4dd]
- Updated dependencies [dee948e]
- Updated dependencies [b98ef11]
- Updated dependencies [e7a296e]
- Updated dependencies [1d6c7e1]
- Updated dependencies [0535b12]
- Updated dependencies [da31c4a]
- Updated dependencies [9dfa761]
- Updated dependencies [1620549]
- Updated dependencies [0561bc2]
- Updated dependencies [bf64ccb]
- Updated dependencies [0081764]
- Updated dependencies [936098e]
- Updated dependencies [140760d]
- Updated dependencies [29f5429]
- Updated dependencies [11a1f7d]
- Updated dependencies [648db16]
- Updated dependencies [df99db5]
- Updated dependencies [4116931]
- Updated dependencies [b070b47]
- Updated dependencies [91761bf]
- Updated dependencies [f3f2e33]
- Updated dependencies [79c1d2d]
- Updated dependencies [86ef920]
- Updated dependencies [4c020c9]
- Updated dependencies [2bdd3dc]
- Updated dependencies [180e6f7]
- Updated dependencies [17df4a2]
- Updated dependencies [f1525fe]
- Updated dependencies [53b15c1]
- Updated dependencies [5f0cdf8]
- Updated dependencies [cfd4eaf]
- Updated dependencies [bb76091]
- Updated dependencies [99fc6b1]
- Updated dependencies [982bd1e]
- Updated dependencies [2dd17b0]
- Updated dependencies [215c31b]
- Updated dependencies [21c1b1f]
- Updated dependencies [3bbd689]
- Updated dependencies [47c4e8f]
- Updated dependencies [04dee28]
- Updated dependencies [e1a4b94]
- Updated dependencies [5b0c051]
- Updated dependencies [dd44a57]
- Updated dependencies [2cf76b4]
- Updated dependencies [9faf836]
- Updated dependencies [00143f5]
- Updated dependencies [8f8f234]
- Updated dependencies [7f93297]
- Updated dependencies [a8a21a8]
- Updated dependencies [68dec74]
- Updated dependencies [7e388f6]
- Updated dependencies [4b0041e]
- Updated dependencies [b7b2e55]
  - tancommerce@0.1.0-alpha.14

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
