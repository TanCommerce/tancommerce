# Research: Fresh Storefront Checkout Delivery

## Candidate artifacts

**Decision**: validate a locally packed candidate in an isolated generated project, and retain a separate registry-alpha catalog smoke.

**Rationale**: the published `tancommerce@0.1.0-alpha.0` is catalog-focused, while the current template strips checkout. `@tancommerce/create` is not currently on npm. `packages/create/scripts/prepare-cms.mjs` currently assumes a registry version and runs `npm pack tancommerce@<version>`, so a `file:` dependency requires explicit supported handling or an isolated test registry. The candidate must be identified and must not depend on workspace links.

**Alternative**: publish a new package first. Rejected because publication is not authorized and would conflate validation with release.

## CMS integration

**Decision**: compose operations and routes using the pinned CMS public interfaces and preserve the host's shopper identity, staff permissions and shared transactional adapter.

**Rationale**: [CMS ecommerce starter](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/starters/ecommerce-storefront/README.md) is single-tenant and demonstrates a limited checkout; [actors](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/architecture/actors.md) separates host shoppers from staff, and [storage](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/architecture/storage.md) provides atomicity per adapter, not across databases. Upstream main matched the pin on 2026-12-11.

**Alternative**: copy the CMS starter's local commerce implementation. Rejected because reusable commerce belongs in TanCommerce and host composition must remain independent of the demo.

## Transport and provider evidence

**Decision**: test the registered CMS typed client and the generated starter's actual transport. Verify raw-body signed webhooks, interrupted replay and independent Stripe test-mode behavior; capture guest email and redeem the resulting link.

**Rationale**: an operation may be transport-public while server ownership checks still authorize its records. A typed-client test alone does not establish the starter's actual fetch path. Real Stripe and mail evidence are distinct from provider fixtures.

**Alternative**: treat mocked provider success or the catalog smoke as release readiness. Rejected because neither validates the generated payment journey.
