# WooCommerce build and configuration review

The [review](./woo-11-4-1-build-review.csv) maps the 24 changed build and
configuration paths between [11.3.2](https://github.com/woocommerce/woocommerce/tree/11.3.2/plugins/woocommerce)
and [11.4.1](https://github.com/woocommerce/woocommerce/tree/11.4.1/plugins/woocommerce).
The tagged blobs were checked against their Git object hashes on 2026-12-26.
The review identifies dependency, build, test and host integration implications.
It does not establish runtime compatibility or parity.

Run `python3 scripts/reference/woocommerce-11-4-1-build-review.py` to verify
path coverage and blob identities against the tagged trees. Saved recursive trees
can be supplied with `--base-tree` and `--target-tree`. Runtime caller and
host acceptance remain separate gates. In particular, dependency updates do not
establish scheduler, payment or agent integration support.
