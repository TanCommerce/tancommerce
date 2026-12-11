# Deferred first releases

The `@tancommerce/create` and `@tancommerce/min-max-quantity` packages have not
yet been published to npm and cannot have trusted publishers until they exist.
They are temporarily ignored by Changesets so that the existing `tancommerce`
trusted publisher can be validated independently. Their release notes are
preserved here; restore them as Changeset files and remove the corresponding
ignore entries when their first-publication and trust setup is ready.

## @tancommerce/create: minor

Introduce the TanCommerce storefront generator with the catalog starter and
the checkout starter for locally built candidates.

## @tancommerce/create: patch

Handle guest recovery links opened in an existing storefront tab and close CMS
storage when the generated server shuts down.

## @tancommerce/min-max-quantity: minor

Add optional product and variant quantity rules, with checkout validation and
transaction coordination for concurrent rule changes.
