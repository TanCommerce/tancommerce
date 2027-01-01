# M02 / 11.4.2 product CSV path safety

## Reference behavior

WooCommerce 11.4.2 adds defensive path handling in `FilesystemUtil`. The upload validator rejects NUL bytes before readability checks and restricts paths to the WordPress root or uploads directory. Path resolution avoids treating stream URLs as direct candidates, validates candidates before returning them, and returns a failing fallback when no candidate qualifies. Path containment checks normalize traversal and account for symlink resolution. The tagged tests verify that outside-root, UNC, stream, drive, traversal, and symlink-escaping values do not reach filesystem reads.

Sources:

- [WooCommerce 11.4.2 FilesystemUtil](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/src/Internal/Utilities/FilesystemUtil.php), especially `validate_upload_file_path`, `resolve_upload_file_path`, and `file_is_in_directory`.
- [WooCommerce 11.4.2 FilesystemUtil tests](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/tests/php/src/Internal/Utilities/FilesystemUtilTest.php), especially the outside-directory, location-first, and symlink-traversal cases.

## TanCommerce boundary and local evidence

TanCommerce product CSV import accepts image references only as distinct, public CMS media paths matching `/api/media/<single-segment-id>`. It does not accept local paths, stream URLs, external URLs, or nested media paths. External media must first be imported into the host media library. The product CSV operation uses this parser and writes CMS product records. It does not resolve server paths or fetch image URLs.

`packages/core/tests/product-csv-ops.test.ts` exercises the authenticated import operation with traversal, encoded traversal, absolute Unix and Windows paths, UNC, `file://`, `phar://`, HTTPS, and NUL-containing image values. Each row is rejected with an `Images` error, no matching product is written, and a spy confirms no outbound `fetch` call. The existing media parser and import tests cover the accepted path shape and external URL rejection. The operation test passed 11 tests in the file.

This is a tested architecture boundary for the record-based TanCommerce importer. WooCommerce's local filesystem API behavior is not implemented or claimed. Symlink resolution is inapplicable because this import operation never resolves a path on the server. A host that accepts its own local-file import input must establish its own containment, symlink, and filesystem-read guarantees.

## Evidence status and limits

| Stage                  | State                                                                                                                             |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Specified              | The 11.4.2 filesystem delta and the TanCommerce media-reference boundary are documented here.                                     |
| Implemented            | The existing parser restricts image references to a single public CMS media path segment.                                         |
| Locally verified       | The product CSV operation regression test rejects hostile path forms before product writes and records zero outbound fetch calls. |
| Provider/host verified | Not applicable to this package-level import operation. A host-specific local-file upload workflow has not been tested here.       |
| Merged                 | Included on `origin/main` at `aba8f02b2cab3a6cc13575d5b8f23c9da5d5ba51` (PR #781).                                                |
| Released               | No released artifact evidence is claimed.                                                                                         |

This evidence addresses the filesystem/path subset of D1142-03. It does not assess variation filtering, variation search, attribute-filter request construction, large catalog bulk edits, or full CAT-004/005/015/020/021/027 parity.
