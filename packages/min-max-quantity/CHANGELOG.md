# @tancommerce/min-max-quantity

## 0.4.0

### Minor Changes

- 7f0470b: Round-trip registered quantity metadata for variable products and variations through CSV export and mapped catalog import.

### Patch Changes

- d02af77: Resolve variation and category quantity limits per field, and honor variation and all-item order exclusions.
- f51296f: Pass checkout destinations to validation extensions and require server-resolved
  tax-inclusive merchandise values for Min/Max order-value limits. Hosts using
  value limits must configure the new resolver.
- 02cd982: Align public category guidance with checkout precedence and distinguish combined limits from individual variation limits.
- Updated dependencies [6b1dd09]
- Updated dependencies [5294c66]
- Updated dependencies [034c69a]
- Updated dependencies [ff8e083]
- Updated dependencies [52876b5]
- Updated dependencies [705a84c]
- Updated dependencies [30fe32c]
- Updated dependencies [5636b0a]
- Updated dependencies [5636b0a]
- Updated dependencies [7c7b74d]
- Updated dependencies [f51296f]
- Updated dependencies [946eff4]
- Updated dependencies [6318896]
- Updated dependencies [7e2ef52]
- Updated dependencies [90b2eec]
- Updated dependencies [680cd18]
- Updated dependencies [e7087f7]
- Updated dependencies [40df18a]
- Updated dependencies [3e3434a]
- Updated dependencies [5636b0a]
- Updated dependencies [5636b0a]
- Updated dependencies [d17a575]
- Updated dependencies [41e567f]
- Updated dependencies [f917e3c]
- Updated dependencies [1b4b9d3]
- Updated dependencies [b2b9507]
- Updated dependencies [cd38888]
- Updated dependencies [af161b6]
- Updated dependencies [f7572e9]
- Updated dependencies [2632d3d]
- Updated dependencies [7f0470b]
- Updated dependencies [1274fc8]
- Updated dependencies [c427114]
- Updated dependencies [c90109d]
- Updated dependencies [f6abac9]
- Updated dependencies [891ff8a]
- Updated dependencies [976ef9d]
  - tancommerce@0.15.0

## 0.3.0

### Minor Changes

- 341bc3c: Expose bounded public quantity-rule batches and show quantity guidance on catalog and grouped-product pages. Show configured order limits in cart and checkout summaries. Checkout continues to enforce current server rules.

## 0.2.0

### Minor Changes

- cdf2d4c: Support WooCommerce Min/Max product quantity metadata in the existing simple-product CSV export, preview, and import operations.

### Patch Changes

- 210cf30: Remove retired alpha install-tag guidance from the package READMEs.
- Updated dependencies [3efa8b4]
- Updated dependencies [8598415]
- Updated dependencies [cfc7c42]
- Updated dependencies [5863177]
- Updated dependencies [cdf2d4c]
- Updated dependencies [0bc8f1b]
- Updated dependencies [63215b4]
- Updated dependencies [7c0118d]
- Updated dependencies [dd428d2]
- Updated dependencies [ee8dcd3]
  - tancommerce@0.2.0

## 0.1.1

### Patch Changes

- b825946: Simplify the core npm guide and update package links for the stable 0.x setup path.
- Updated dependencies [b825946]
  - tancommerce@0.1.1

## 0.1.0

### Minor Changes

- 6ab0a40: Support quantity rules that aggregate selected variants of a variable product.
- 076a8b3: Add server-enforced category quantity rules with product exclusions and category constraints for public variant displays.
- f806671: Support checkout order item-count limits and product exclusions from those limits.
- 0bd0704: Add optional product and variant quantity rules, with checkout validation and transaction coordination for concurrent rule changes.
- 98768b3: Add server-validated order merchandise-value minimums and maximums in an explicitly configured currency.
- de458dd: Redact raw variant fields from generic public CMS reads; use the catalog projection for shopper-visible variant data. Published variant IDs remain visible under the pinned CMS public-read behavior.
  
  Update the quantity-rule extension to resolve public variants safely when raw fields are protected. The core and extension releases must be coordinated for stores using the public quantity-rule operation.

### Patch Changes

- 2b9d933: Improve package README navigation and clarify installation and configuration guidance.
- 62265b0: Improve npm-facing package descriptions and setup guidance.
- 0bd0704: Enable automated alpha releases with npm trusted publishing.
- Updated dependencies [8735d8d]
- Updated dependencies [c4c9914]
- Updated dependencies [b6a9f92]
- Updated dependencies [a461433]
- Updated dependencies [661ac52]
- Updated dependencies [d739182]
- Updated dependencies [50b0d43]
- Updated dependencies [0d6d088]
- Updated dependencies [f8a2ed1]
- Updated dependencies [c343149]
- Updated dependencies [c22666f]
- Updated dependencies [588f5e1]
- Updated dependencies [2520c99]
- Updated dependencies [dbebb26]
- Updated dependencies [bc85a70]
- Updated dependencies [3cfc316]
- Updated dependencies [d0c069b]
- Updated dependencies [021e086]
- Updated dependencies [1d10595]
- Updated dependencies [1354d2b]
- Updated dependencies [216790a]
- Updated dependencies [57233c6]
- Updated dependencies [b46e17c]
- Updated dependencies [8c3e850]
- Updated dependencies [b96dcc3]
- Updated dependencies [e9392c0]
- Updated dependencies [42162ad]
- Updated dependencies [24068df]
- Updated dependencies [ab0e18f]
- Updated dependencies [f47926d]
- Updated dependencies [64a3e64]
- Updated dependencies [0054ddc]
- Updated dependencies [9ee7277]
- Updated dependencies [c5d5eb1]
- Updated dependencies [2dd4ec3]
- Updated dependencies [7786b64]
- Updated dependencies [4f4c4d8]
- Updated dependencies [61011e6]
- Updated dependencies [83503fd]
- Updated dependencies [f66d9d3]
- Updated dependencies [6db8730]
- Updated dependencies [6de0e2e]
- Updated dependencies [95d5dd2]
- Updated dependencies [90d544d]
- Updated dependencies [313538c]
- Updated dependencies [e67599e]
- Updated dependencies [e0884f3]
- Updated dependencies [54ad61c]
- Updated dependencies [ebaf14c]
- Updated dependencies [70da9ba]
- Updated dependencies [b18f162]
- Updated dependencies [5f3c242]
- Updated dependencies [ea0f31e]
- Updated dependencies [a08ce6a]
- Updated dependencies [59e4b36]
- Updated dependencies [e466753]
- Updated dependencies [6313a1e]
- Updated dependencies [708b4dd]
- Updated dependencies [6f95e23]
- Updated dependencies [ef4843e]
- Updated dependencies [dee948e]
- Updated dependencies [a262c40]
- Updated dependencies [b98ef11]
- Updated dependencies [e7a296e]
- Updated dependencies [f10a51e]
- Updated dependencies [3906e12]
- Updated dependencies [5a4a838]
- Updated dependencies [b767463]
- Updated dependencies [1d6c7e1]
- Updated dependencies [7d5ae81]
- Updated dependencies [ac0dd91]
- Updated dependencies [0535b12]
- Updated dependencies [bf223d4]
- Updated dependencies [da31c4a]
- Updated dependencies [27ed4ab]
- Updated dependencies [601ae80]
- Updated dependencies [50bd4b9]
- Updated dependencies [fa375bc]
- Updated dependencies [8edd695]
- Updated dependencies [c3e66f9]
- Updated dependencies [2b9d933]
- Updated dependencies [f27ecda]
- Updated dependencies [9dfa761]
- Updated dependencies [1620549]
- Updated dependencies [0561bc2]
- Updated dependencies [3eb719a]
- Updated dependencies [bf64ccb]
- Updated dependencies [710351b]
- Updated dependencies [77361dd]
- Updated dependencies [4d3967d]
- Updated dependencies [17ad136]
- Updated dependencies [dd1949c]
- Updated dependencies [7c2819c]
- Updated dependencies [0081764]
- Updated dependencies [936098e]
- Updated dependencies [6ca6506]
- Updated dependencies [ccc2c42]
- Updated dependencies [b38dd97]
- Updated dependencies [5488c39]
- Updated dependencies [04f9036]
- Updated dependencies [140760d]
- Updated dependencies [29f5429]
- Updated dependencies [a88bc68]
- Updated dependencies [a7fa6b5]
- Updated dependencies [11a1f7d]
- Updated dependencies [43876ae]
- Updated dependencies [648db16]
- Updated dependencies [6bf4858]
- Updated dependencies [df99db5]
- Updated dependencies [50a6bef]
- Updated dependencies [a38980c]
- Updated dependencies [4116931]
- Updated dependencies [62265b0]
- Updated dependencies [96f8145]
- Updated dependencies [c5f8dd6]
- Updated dependencies [c7094f3]
- Updated dependencies [b070b47]
- Updated dependencies [b27aa34]
- Updated dependencies [dcda2a0]
- Updated dependencies [91761bf]
- Updated dependencies [f3f2e33]
- Updated dependencies [79c1d2d]
- Updated dependencies [449f8c3]
- Updated dependencies [6539e02]
- Updated dependencies [abe9de3]
- Updated dependencies [86ef920]
- Updated dependencies [4c020c9]
- Updated dependencies [2bdd3dc]
- Updated dependencies [180e6f7]
- Updated dependencies [1190722]
- Updated dependencies [17df4a2]
- Updated dependencies [f1525fe]
- Updated dependencies [d79d70e]
- Updated dependencies [53b15c1]
- Updated dependencies [0e97b9b]
- Updated dependencies [da234d0]
- Updated dependencies [12ef781]
- Updated dependencies [5f0cdf8]
- Updated dependencies [cfd4eaf]
- Updated dependencies [bb76091]
- Updated dependencies [99fc6b1]
- Updated dependencies [bfb5147]
- Updated dependencies [fe6fe27]
- Updated dependencies [903294d]
- Updated dependencies [4be990d]
- Updated dependencies [982bd1e]
- Updated dependencies [11bd273]
- Updated dependencies [2dd17b0]
- Updated dependencies [215c31b]
- Updated dependencies [21c1b1f]
- Updated dependencies [a85d374]
- Updated dependencies [3bbd689]
- Updated dependencies [0eb4df4]
- Updated dependencies [179d339]
- Updated dependencies [47c4e8f]
- Updated dependencies [04dee28]
- Updated dependencies [313b230]
- Updated dependencies [e1a4b94]
- Updated dependencies [5b0c051]
- Updated dependencies [dd44a57]
- Updated dependencies [2cf76b4]
- Updated dependencies [8feedbe]
- Updated dependencies [de458dd]
- Updated dependencies [9faf836]
- Updated dependencies [7bd21fd]
- Updated dependencies [35c8a1c]
- Updated dependencies [00143f5]
- Updated dependencies [8f8f234]
- Updated dependencies [7f93297]
- Updated dependencies [a8a21a8]
- Updated dependencies [68dec74]
- Updated dependencies [7e388f6]
- Updated dependencies [4b0041e]
- Updated dependencies [b7b2e55]
  - tancommerce@0.1.0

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
