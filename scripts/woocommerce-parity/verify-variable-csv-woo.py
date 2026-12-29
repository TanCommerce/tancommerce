"""Verify bounded variable CSV export with a disposable WooCommerce runtime.

Requires Docker, Node.js, curl and the pinned WordPress and MariaDB
images. Docker may pull images that are missing locally. No ports are published. All containers and the network are removed.
"""

import hashlib
import json
from pathlib import Path
import secrets
import subprocess as sp
import tempfile
import time
import uuid
import zipfile

WORKTREE = Path(__file__).resolve().parents[2]
WORDPRESS_IMAGE = "wordpress:php8.3-fpm-alpine@sha256:4346c4597e9b531f8681d1263daf6b42e135755fba2dd44155a7963f09cc570a"
MARIADB_IMAGE = "mariadb:11.8@sha256:f9c8e1499321d4fef75cd16828bfa6e64a108710ab50c27a27e27812f22afc24"
WOO_SHA256 = "6070f03b539574e8f74e1fecbe46f310f8319bdc5b75e67f2c080c1f0834b478"
suffix = uuid.uuid4().hex[:10]
net = "tc-ref-net-" + suffix
db = "tc-ref-db-" + suffix
wp = "tc-ref-wp-" + suffix
password = secrets.token_hex(16)


def run(args, **kw):
    return sp.run(args, check=True, **kw)


def quiet(args):
    return run(args, stdout=sp.DEVNULL, stderr=sp.PIPE)


def php(code):
    return run(
        ["docker", "exec", "-i", wp, "php"], input=code, text=True, capture_output=True
    ).stdout


try:
    with tempfile.TemporaryDirectory(prefix="tc-woo-reference-") as tmp:
        archive = tmp + "/woo.zip"
        quiet(
            [
                "curl",
                "-fsSL",
                "https://downloads.wordpress.org/plugin/woocommerce.11.4.1.zip",
                "-o",
                archive,
            ]
        )
        if hashlib.sha256(Path(archive).read_bytes()).hexdigest() != WOO_SHA256:
            raise RuntimeError("WooCommerce archive checksum changed.")
        with zipfile.ZipFile(archive) as z:
            z.extractall(tmp)
        quiet(["docker", "network", "create", net])
        quiet(
            [
                "docker",
                "run",
                "--rm",
                "-d",
                "--name",
                db,
                "--network",
                net,
                "-e",
                "MARIADB_ROOT_PASSWORD=" + password,
                "-e",
                "MARIADB_DATABASE=wordpress",
                MARIADB_IMAGE,
            ]
        )
        quiet(
            [
                "docker",
                "run",
                "--rm",
                "-d",
                "--name",
                wp,
                "--network",
                net,
                "-e",
                "WORDPRESS_DB_HOST=" + db,
                "-e",
                "WORDPRESS_DB_USER=root",
                "-e",
                "WORDPRESS_DB_PASSWORD=" + password,
                "-e",
                "WORDPRESS_DB_NAME=wordpress",
                WORDPRESS_IMAGE,
            ]
        )
        for i in range(60):
            if (
                sp.run(
                    [
                        "docker",
                        "exec",
                        db,
                        "mariadb-admin",
                        "ping",
                        "-uroot",
                        "-p" + password,
                    ],
                    stdout=sp.DEVNULL,
                    stderr=sp.DEVNULL,
                ).returncode
                == 0
            ):
                break
            time.sleep(1)
        else:
            raise RuntimeError("DB did not start")
        for i in range(30):
            if (
                sp.run(
                    ["docker", "exec", wp, "test", "-f", "/var/www/html/wp-config.php"]
                ).returncode
                == 0
            ):
                break
            time.sleep(1)
        for i in range(60):
            probe = (
                "mysqli_report(MYSQLI_REPORT_OFF); "
                "exit(@mysqli_connect(getenv('WORDPRESS_DB_HOST'),"
                "getenv('WORDPRESS_DB_USER'),getenv('WORDPRESS_DB_PASSWORD'),"
                "getenv('WORDPRESS_DB_NAME')) ? 0 : 1);"
            )
            if (
                sp.run(
                    ["docker", "exec", wp, "php", "-r", probe],
                    stdout=sp.DEVNULL,
                    stderr=sp.DEVNULL,
                ).returncode
                == 0
            ):
                break
            time.sleep(1)
        else:
            raise RuntimeError("WordPress could not connect to MariaDB.")
        quiet(
            [
                "docker",
                "cp",
                tmp + "/woocommerce",
                wp + ":/var/www/html/wp-content/plugins/woocommerce",
            ]
        )
        bootstrap = """<?php
define('WP_INSTALLING', true);
define('DISABLE_WP_CRON', true);
define('WP_HTTP_BLOCK_EXTERNAL', true);
require '/var/www/html/wp-load.php';
require_once ABSPATH . 'wp-admin/includes/upgrade.php';
add_filter('pre_wp_mail', '__return_true');
wp_install('TanCommerce reference','admin','admin@example.test',true,'','temporary-password');
require_once ABSPATH . 'wp-admin/includes/plugin.php';
$r=activate_plugin('woocommerce/woocommerce.php');
if (is_wp_error($r)) { throw new Exception($r->get_error_message()); }
echo 'installed';
"""
        print(php(bootstrap), flush=True)
        print(
            php(
                """<?php
define('DISABLE_WP_CRON', true); define('WP_HTTP_BLOCK_EXTERNAL', true);
require '/var/www/html/wp-load.php';
WC_Install::install();
echo 'Woo '.WC_VERSION;
"""
            ),
            flush=True,
        )
        # Produce the same bounded CSV rows as the TanCommerce export operation.
        node = """import {variableProductCsvRows,serializeVariableProductCsv} from './packages/core/src/variable-product-csv.ts';
const doc=(id,doc,published=true)=>({id,doc,published});
const result=variableProductCsvRows({
 product:doc('p',{title:'Shirt',sku:'TC-SHIRT',mpn:'000123',description:'First\\nSecond',attributeTerms:['red','blue'],defaultVariationTerms:['red'],sharedStockEnabled:true,sharedStockQuantity:7,backorders:'notify',lowStockAmountOverride:{enabled:true,amount:4}}),
 variants:[
 doc('v1',{product:'p',sku:'TC-RED',gtin:'00012345678905',currency:'USD',priceCents:1200,salePriceEnabled:true,salePriceCents:'1000',saleStartsOn:'2026-03-08',saleEndsOn:'2026-03-08',inventory:0,trackInventory:false,stockSource:'product',backorders:'no',isActive:true,variationAttributeTerms:['red']}),
 doc('v2',{product:'p',sku:'TC-ANY',currency:'USD',priceCents:1500,inventory:2,trackInventory:true,isActive:true,lowStockAmountOverrideEnabled:true,lowStockAmount:0,variationAttributeTerms:[],variationAnyAttributes:['color']})],
 attributes:[doc('color',{name:'Color'})],
 terms:[doc('red',{name:'Red',attribute:'color'}),doc('blue',{name:'Blue',attribute:'color'})]
});
process.stdout.write(serializeVariableProductCsv(result.headers,result.rows));"""
        csv = run(
            ["node", "--input-type=module", "-e", node],
            cwd=WORKTREE,
            capture_output=True,
            text=True,
        ).stdout
        run(
            ["docker", "exec", "-i", wp, "sh", "-c", "cat > /tmp/tc-products.csv"],
            input=csv,
            text=True,
        )
        result = php(
            """<?php
define('DISABLE_WP_CRON', true); define('WP_HTTP_BLOCK_EXTERNAL', true);
require '/var/www/html/wp-load.php';
update_option('timezone_string', 'America/New_York');
require_once WC_ABSPATH . 'includes/import/abstract-wc-product-importer.php';
require_once WC_ABSPATH . 'includes/import/class-wc-product-csv-importer.php';
$mapping=['ID'=>'id','Type'=>'type','SKU'=>'sku','GTIN, UPC, EAN, or ISBN'=>'global_unique_id','MPN'=>'mpn','Name'=>'name','Published'=>'published',
'Visibility in catalog'=>'catalog_visibility','Description'=>'description','Date sale price starts'=>'date_on_sale_from',
'Date sale price ends'=>'date_on_sale_to','Tax status'=>'tax_status','Tax class'=>'tax_class','In stock?'=>'stock_status',
'Stock'=>'stock_quantity','Low stock amount'=>'low_stock_amount','Backorders allowed?'=>'backorders','Sold individually?'=>'sold_individually',
'Allow customer reviews?'=>'reviews_allowed','Sale price'=>'sale_price','Regular price'=>'regular_price',
'Parent'=>'parent_id','Position'=>'menu_order','TanCommerce currency'=>''];
for($i=1;$i<=100;$i++){foreach(['name'=>'name','value(s)'=>'value','visible'=>'visible','global'=>'taxonomy','default'=>'default'] as $label=>$key){$mapping["Attribute $i $label"]="attributes:$key$i";}}
$importer=new WC_Product_CSV_Importer('/tmp/tc-products.csv',['mapping'=>$mapping,'parse'=>true,'prevent_timeouts'=>false]);
$result=$importer->import();
$parent_id=wc_get_product_id_by_sku('TC-SHIRT');
$p=wc_get_product($parent_id);
$red=wc_get_product(wc_get_product_id_by_sku('TC-RED'));
$any=wc_get_product(wc_get_product_id_by_sku('TC-ANY'));
$out=['version'=>WC_VERSION,'result'=>$result,'parent'=>$parent_id,'type'=>$p?$p->get_type():null,
 'description'=>$p?$p->get_description():null,'defaults'=>$p?$p->get_default_attributes():null,
 'red_parent'=>$red?$red->get_parent_id():null,'red_attributes'=>$red?$red->get_attributes():null,
 'any_parent'=>$any?$any->get_parent_id():null,'any_attributes'=>$any?$any->get_attributes():null,
 'red_gtin'=>$red?$red->get_global_unique_id():null,'price'=>$red?$red->get_regular_price():null,'sale_price'=>$red?$red->get_sale_price('edit'):null,
 'sale_start_utc'=>$red&&$red->get_date_on_sale_from('edit')?gmdate('Y-m-d H:i:s',$red->get_date_on_sale_from('edit')->getTimestamp()):null,
 'sale_end_utc'=>$red&&$red->get_date_on_sale_to('edit')?gmdate('Y-m-d H:i:s',$red->get_date_on_sale_to('edit')->getTimestamp()):null,
 'red_stock_source'=>$red?$red->get_manage_stock():null,'red_stock'=>$red?$red->get_stock_quantity():null,'low_parent'=>$p?$p->get_low_stock_amount():null,'low_any'=>$any?$any->get_low_stock_amount():null];
echo json_encode($out);
"""
        )
        observed = json.loads(result)
        assert observed["version"] == "11.4.1", observed
        assert observed["result"]["failed"] == [], observed
        assert len(observed["result"]["imported"]) == 1, observed
        assert len(observed["result"]["imported_variations"]) == 2, observed
        assert observed["type"] == "variable", observed
        assert observed["description"] == "First\nSecond", observed
        assert observed["defaults"] == {"color": "Red"}, observed
        assert (
            observed["red_parent"] == observed["parent"] == observed["any_parent"]
        ), observed
        assert observed["red_attributes"] == {"color": "Red"}, observed
        assert observed["any_attributes"] == {"color": ""}, observed
        assert observed["red_gtin"] == "00012345678905", observed
        assert observed["price"] == "12.00", observed
        assert observed["sale_price"] == "10.00", observed
        assert observed["sale_start_utc"] == "2026-03-08 05:00:00", observed
        assert observed["sale_end_utc"] == "2026-03-09 03:59:59", observed
        assert observed["red_stock_source"] == "parent", observed
        assert observed["red_stock"] == 7, observed
        assert observed["low_parent"] == 4, observed
        assert observed["low_any"] == 0, observed
        print(
            "WooCommerce 11.4.1 imported the parent and both variations successfully.",
            flush=True,
        )
finally:
    for name in [wp, db]:
        sp.run(["docker", "rm", "-f", "-v", name], stdout=sp.DEVNULL, stderr=sp.DEVNULL)
    sp.run(["docker", "network", "rm", net], stdout=sp.DEVNULL, stderr=sp.DEVNULL)
