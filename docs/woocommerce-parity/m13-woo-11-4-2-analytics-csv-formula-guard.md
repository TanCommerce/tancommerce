# WooCommerce 11.4.2 analytics CSV formula guard

**Observed:** 2027-01-01  
**WooCommerce source:** 11.4.2, `be97282db145812d98dc439275117fd295b496bc`  
**TanCommerce source:** `origin/main` at `1af6095f1ae8683df8b40555642c7789b023656d`, plus this worktree change

WooCommerce 11.4.2 changes `ReportCSVExporter::escape_data` to place a formula guard after semicolons and line breaks when the following characters begin a spreadsheet formula. Its source comment explains that spreadsheets may split on semicolons or line breaks. This is part of the D1142-05 Analytics CSV source delta, not evidence that all Analytics behavior is equivalent. See the [tagged exporter source](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/src/Admin/ReportCSVExporter.php#L467-L483).

TanCommerce's shared `csvField` helper previously guarded formula markers only at the start of the whole field. That left a cell such as `Widget; =1+1` unguarded in spreadsheet locales that treat semicolons as delimiters. A product-sales report regression now covers a formula after a semicolon and a tab-prefixed formula after an embedded newline. The helper adds an apostrophe after those separators before spreadsheet interpretation. Existing product and category report tests continue to cover leading whitespace, formula markers, CSV quotes, commas and line breaks.

## Local evidence

The regression was added first and failed against the prior helper. After the helper change, this command passed:

```sh
vp test packages/core/tests/product-sales-csv.test.ts packages/core/tests/category-sales-csv.test.ts packages/core/tests/order-summary-csv.test.ts
```

Vitest reported 3 files and 15 tests passed. This verifies the named local report serializers. It does not verify every Analytics report, browser spreadsheet application, host route or released package.

The matching WooCommerce 11.4.2 report-view change checks that URL-selected report names are registered before a report name becomes a REST path. TanCommerce uses named report routes and a fixed `tancommerceGetProductSalesReport` CMS operation. A loader test passes crafted `report` and `endpoint` values through the report loader and verifies that neither is forwarded as operation input. The test file reported 8 passing tests. This is local code evidence for the product-sales loader, not a representative-host test of every report route.

## Remaining D1142-05 gaps

- The full 11.4.2 Analytics source-to-capability mapping still requires review and approval.
- The crafted URL acceptance covers the product-sales loader only. Other report routes and filter combinations still need review and testing.
- The supported report inventory, representative-host access controls and released-package behavior remain separate parity gates.
