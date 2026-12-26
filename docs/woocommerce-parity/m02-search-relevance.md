# M02 catalog search relevance

WooCommerce 11.4.1 defaults searches with positive terms to relevance in its [catalog query](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/class-wc-query.php#L763). Its [search query](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/class-wc-query.php#L1068) combines terms across title, excerpt and content. The [WordPress 6.9 query implementation](https://github.com/WordPress/wordpress-develop/blob/6.9/src/wp-includes/class-wp-query.php#L1629) describes the title-first ranking. Sources inspected 2026-12-26.

TanCommerce searches public titles, descriptions and active variant SKUs. It supports quoted phrases, exclusions and multiple terms. Default searches with positive terms use relevance, with an explicit catalog order still available. Searches containing only exclusions use catalog order. Equal ranks use descending product IDs for stable pagination. The starter offers relevance when the installed catalog advertises support.

The comparison is limited to the available fields. Locale-specific WordPress stopwords, SQL collation, excerpt and content ranking, and plugin query filters are not reproduced. The English stopword list is used for unquoted positive terms. Search visibility and other filters apply before ranking and pagination.

Local CMS tests cover ranking, exclusions, quoted phrases, unpublished products and pagination. Starter tests cover the default, explicit order and older catalogs. Hosted, representative-host and released-artifact verification remain separate gates. Popularity ordering remains open.
