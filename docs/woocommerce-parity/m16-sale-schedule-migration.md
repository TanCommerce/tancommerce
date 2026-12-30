# M16 sale schedule migration

The [WooCommerce 11.4.1 product sale check](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/abstracts/abstract-wc-product.php)
compares sale timestamps with the current time. The [product editor](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/admin/meta-boxes/class-wc-meta-box-product-data.php)
sets the end date to 23:59:59. The [REST product reference](https://woocommerce.github.io/woocommerce-rest-api-docs/v3.html#product-properties)
describes local and GMT sale dates. These sources were checked on 2026-12-30.

For scheduled simple products, include the verified source store time zone as
`storeTimeZone` in the snapshot. Supply both local date fields for every
product when any product has a schedule. Use null for an absent boundary.
Optional GMT values must agree with the local dates and time zone.

Only starts at local midnight and ends at local 23:59:59 can be represented.
Partial days, conflicting GMT values, missing source dates, invalid zones and
schedules without a sale price block conversion. Scheduled external,
grouped and variable products are outside this slice.

The generated CSV includes the source time zone. Staff preview and import
compare it with the target store setting, including inside the import
transaction. Configure and verify the target setting before import. A later
store time-zone change will change the interpretation of stored calendar dates.

The tests cover a daylight-saving transition, sale activation boundaries,
mismatched target configuration, staff authorization and export reconciliation.
A production cutover still requires source and target verification.
