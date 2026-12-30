# Review spam moderation

WooCommerce lets merchants move reviews to Spam and approve reviews from the
moderation workflow. See [Product reviews](https://woocommerce.com/document/product-reviews/)
and the [WooCommerce 11.4.1 review implementation](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/class-wc-comments.php).
The documentation was checked on 2026-12-23.

TanCommerce exposes Spam as a review status in the native CMS collection.
Only approved reviews can be published. A shopper's order review link excludes
spam and rejected reviews and cannot restore them. Staff can review the
record and approve it through the CMS.

The focused tests cover public visibility, rejection of published spam,
staff restoration and attempts to resubmit a spammed order review. Automatic
spam detection remains outside this workflow.

The staff moderation operation also returns an outcome for each selected review.
Authorized reviews with a stale revision are reported as changed. Missing and
inaccessible reviews are reported as unavailable. The starter identifies skipped
reviews so staff can inspect the refreshed queue before deciding again. The
existing updated and skipped counts remain available. Local tests cover mixed
results and stale replay.

After building, run `pnpm --dir packages/starter run review-moderation:verify-host`
to verify the built operation through CMS HTTP with PGlite. It checks staff
denial, mixed results, publication state and stale replay. This local host check
does not establish deployed-host or released-artifact behavior.
