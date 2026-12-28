# M02 guest product lists

The [WooCommerce shopper lists advisory](https://developer.woocommerce.com/2026/06/26/shopper-lists/)
is the CAT-025 reference for the 11.4.1 comparison.

The starter stores guest lists in browser local storage. A guest can create,
rename and delete lists, add a product from its product page, and remove saved
products. The interface explains that other users of the same browser can see
these lists. Browser storage can be cleared or unavailable.

After sign-in the shopper can explicitly move a browser list to their account.
The account operation validates product visibility and ownership. The browser
copy is removed only after a confirmed save. If the list changed during the
request, the browser copy is retained. An uncertain network result requires
checking account lists before retrying. No automatic import or sharing occurs.

The starter's `guest-product-lists.test.tsx` covers local editing, failed and
successful imports, invalid storage and storage failures. Account authorization
and product validation are covered by `shopper-product-lists.test.ts`.

Public sharing, multiple choices for a single wildcard variation, independent
host verification and published-artifact verification remain open. Browser
lists do not synchronize across devices until explicitly moved to an account.
