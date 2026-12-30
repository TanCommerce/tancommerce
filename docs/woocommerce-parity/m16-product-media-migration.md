# M16 product media migration

The [WooCommerce REST product reference](https://woocommerce.github.io/woocommerce-rest-api-docs/v3.html#product-properties)
and [11.4.1 product REST controller](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/rest-api/Controllers/Version3/class-wc-rest-products-controller.php)
describe product image IDs, URLs, alt text and positions. The controller was
checked on 2026-12-30.

Import the files through the host's authorized CMS media process first.
Verify that each target path serves the intended public asset and that its
accessibility metadata is correct. Supply reviewed mappings in the snapshot.

```json
{
  "imageMappings": [
    {
      "sourceId": 11,
      "sourceUrl": "https://shop.example/front.jpg",
      "sourceAlt": "Front of the mug",
      "targetPath": "/api/media/front.jpg",
      "targetAltVerified": true
    }
  ]
}
```

The converter does not fetch URLs or upload assets. It checks the source ID,
URL and alt text against the mapping. A nonempty source alt requires the
reviewer's `targetAltVerified` attestation. The host remains responsible for
verifying actual media content and accessibility metadata.

When any product has an `images` field, every product must supply an array.
The first image becomes the primary image and subsequent images form the
gallery. Explicit positions are sorted and must be unique and nonnegative.
When positions are absent, array order is used. Mixed positions, missing
mappings and duplicate images block conversion.

The staff CSV importer accepts up to 100 distinct public `/api/media/` paths.
It rejects external URLs and malformed paths. An explicit empty Images
column clears the primary and gallery on an authorized update. Omitting the
column preserves existing media. The export and reconciliation preserve the
ordered paths for supported products.

The local CMS test checks authorization, stored primary and gallery paths,
export reconciliation, clearing and rejection of external URLs. Variable
product media, source file transfer, media metadata migration and production
asset availability require separate host verification.
