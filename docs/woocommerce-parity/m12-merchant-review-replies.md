# M12 merchant replies to product reviews

The comparison is WooCommerce 11.4.1, checked on 2026-12-23. The official
[Product reviews guide](https://woocommerce.com/document/product-reviews/) describes
staff replies grouped with the original review. The [tagged review implementation](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/class-wc-comments.php)
provides the source reference.

TanCommerce adds a plain-text **Store reply** field to the native CMS Reviews
editor. Staff can publish a reply with an approved review. The public review
projection includes the reply only when the review and product are published.
The starter renders the reply within its review. CMS collection permissions and
revision handling govern staff edits. The generic public collection does not
expose the field.

| Scenario                                     | Expected result                                 |
| -------------------------------------------- | ----------------------------------------------- |
| Staff publish a reply on an approved review  | The product review page displays the reply.     |
| A review is pending, rejected or unpublished | Its reply is absent from the public projection. |
| An anonymous caller attempts to edit a reply | CMS rejects the write.                          |
| A reply exceeds 10,000 characters            | CMS validation rejects it.                      |
| A reply contains markup                      | The starter displays it as text.                |

The CMS-backed cases are in `packages/core/tests/catalog-review-content.test.ts`.
Rendering is covered by `packages/starter/tests/product-reviews.test.tsx`.
The implementation supports one editable store reply per review. Multiple
threaded replies, reply notifications and hosted verification remain open.
Local verification does not establish released behavior.
