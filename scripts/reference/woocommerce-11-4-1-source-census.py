#!/usr/bin/env python3
"""Compare WooCommerce tag trees. Candidate mappings require semantic review."""
import argparse
import csv
import json
import subprocess
import sys
from pathlib import Path

TAGS = ("11.3.2", "11.4.1")


def api(path):
    return json.loads(subprocess.check_output(["gh", "api", path], text=True))


def plugin_tree(tag):
    root = api(f"repos/woocommerce/woocommerce/git/trees/{tag}")["tree"]
    plugins = next(item["sha"] for item in root if item["path"] == "plugins")
    children = api(f"repos/woocommerce/woocommerce/git/trees/{plugins}")["tree"]
    woo = next(item["sha"] for item in children if item["path"] == "woocommerce")
    result = api(f"repos/woocommerce/woocommerce/git/trees/{woo}?recursive=1")
    if result.get("truncated"):
        raise ValueError("GitHub returned a truncated tree")
    return result["tree"]


def candidate(path):
    # These are discovery hints, not accepted mappings or implementation evidence.
    rules = (
        ("src/Internal/Abilities/", "INT-17"),
        ("src/Abilities/", "INT-17"),
        ("src/Internal/AgentReadiness/", "INT-022"),
        ("src/StoreApi/Routes/V1/Ucp/", "INT-021"),
        ("src/StoreApi/Schemas/V1/Ucp/", "INT-021"),
        ("src/StoreApi/Utilities/Ucp/", "INT-021"),
        ("src/Internal/StructuredData/", "CAT-029"),
        ("src/Internal/ProductVariations/", "CAT-004 / CAT-018"),
        ("src/Internal/Admin/ImportExport/Product/", "INT-01 / INT-09"),
        ("src/Internal/CLI/ImportExport/Product/", "INT-01 / INT-09"),
        ("includes/import/", "INT-01 / INT-09"),
        ("src/Internal/RestApi/OrderLineItem", "ORD-021"),
        ("includes/class-wc-order-item.php", "ORD-021"),
        ("src/Internal/MCP/", "INT-17"),
        ("includes/admin/meta-boxes/views/html-order-notes", "ORD-010"),
        ("src/Admin/Features/Fulfillments/", "ORD-003 / INT-01"),
        ("src/Internal/Admin/ImportExport/HposOrderExport", "ORD-016"),
        ("src/Internal/Admin/Screens/Settings/Cheque", "PAY-14"),
        ("src/Internal/Admin/Screens/", "ORD-015 / INT-13"),
        ("src/Internal/Orders/ProductSales", "REP-02"),
        ("src/Internal/Orders/UnpaidOrderTimeout", "ORD-009"),
        ("src/Internal/RestApi/Refunds/", "REF-05"),
        ("src/Internal/RestApi/ProductImageUpload", "INT-07 / CAT-005"),
        ("src/Internal/SearchEngineVisibility", "INT-15"),
        ("src/Internal/Session/", "CAT-022"),
        ("src/Internal/Utilities/CurrencySymbol", "ORD-008"),
        ("src/Internal/Utilities/SiteLocale", "MAIL-01 / CAT-029"),
        ("src/Enums/ActionSchedulerFeature", "INT-10"),
        ("src/Internal/StockNotifications/", "MAIL-04"),
        ("src/Internal/EmailEditor/", "MAIL-03"),
        ("src/Internal/OrderReviews/", "REV-03"),
        ("src/Internal/ProductFeed/", "INT-18"),
        ("src/Internal/ProductFilters/", "CAT-027"),
        ("src/Blocks/BlockTypes/AddToCartWithOptions/Variation", "CAT-004 / CAT-018"),
        ("src/Blocks/BlockTypes/AddToCartWithOptions/Grouped", "CAT-002"),
        ("src/Blocks/BlockTypes/AddToCartWithOptions/", "CAT-010"),
        ("src/Blocks/BlockTypes/OrderConfirmation/", "ORD-003 / ORD-011 / DIG-01"),
        ("src/Blocks/BlockTypes/ProductFilter", "CAT-027"),
        ("src/Blocks/BlockTypes/ProductCollection/", "CAT-016 / CAT-028"),
        ("src/Blocks/BlockTypes/ProductImage", "CAT-029"),
        ("src/Blocks/BlockTypes/ProductRating", "REV-01"),
        ("src/Blocks/BlockTypes/ProductAverageRating", "REV-01"),
        ("src/Blocks/BlockTypes/AllReviews", "REV-01"),
        ("src/Blocks/BlockTypes/ReviewsBy", "REV-01"),
        ("src/Blocks/BlockTypes/Checkout", "CAT-023 / CAT-024"),
        ("src/Blocks/BlockTypes/Cart", "CAT-011 / CAT-022"),
        ("src/Blocks/BlockTypes/MiniCart", "CAT-011 / CAT-022"),
        ("src/Blocks/BlockTypes/CustomerAccount", "ORD-011"),
        ("src/Blocks/BlockTypes/Product", "CAT-009 / CAT-016"),
        ("src/StoreApi/Routes/", "INT-16"),
        ("src/StoreApi/Schemas/", "INT-16"),
        ("src/StoreApi/Utilities/", "INT-16"),
        ("includes/rest-api/Controllers/", "INT-07"),
        ("includes/admin/settings/", "ORD-015"),
        ("includes/admin/meta-boxes/", "ORD-002 / CAT-021"),
        ("src/Internal/Checkout/", "CAT-024 / PAY-020"),
        ("src/Internal/Tax/", "TAX"),
        ("src/Admin/API/Reports/", "REP-01 / REP-02 / REP-03"),
        ("src/Admin/Features/Fulfillments/", "ORD"),
        ("src/Internal/PushNotifications/", "MAIL-04"),
        ("src/Internal/LlmsTxt/", "INT-18"),
        ("includes/class-wc-cart", "CAT"),
        ("includes/class-wc-checkout", "CAT-024 / PAY"),
        ("includes/class-wc-coupon", "CPN"),
        ("includes/class-wc-discounts", "PRICE / CPN"),
        ("includes/class-wc-order", "ORD / REF"),
        ("includes/class-wc-payment", "PAY"),
        ("includes/class-wc-download", "DIG"),
        ("includes/class-wc-emails", "MAIL"),
        ("includes/class-wc-privacy", "PRIV"),
    )
    return next((row for prefix, row in rules if path.startswith(prefix)), "UNCLASSIFIED")


def read_tree(path, tag):
    entries = json.loads(Path(path).read_text()) if path else plugin_tree(tag)
    return {
        item["path"]: item["sha"]
        for item in entries
        if item["type"] == "blob"
        and item["path"].startswith(("src/", "includes/"))
        and item["path"].endswith(".php")
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base-tree", help="Local recursive Git tree array for 11.3.2")
    parser.add_argument("--target-tree", help="Local recursive Git tree array for 11.4.1")
    parser.add_argument("--require-review", action="store_true", help="Fail when a changed PHP path lacks a first-pass mapping")
    args = parser.parse_args()
    base = read_tree(args.base_tree, TAGS[0])
    target = read_tree(args.target_tree, TAGS[1])
    review_dir = Path(__file__).resolve().parents[2] / "docs/woocommerce-parity"
    reviews = {}
    for review_path in sorted(review_dir.glob("woo-11-4-1-*-diff-review.csv")):
        with review_path.open(newline="") as file:
            for row in csv.DictReader(file):
                if (
                    not all(row.get(key, "").strip() for key in ("path", "candidate", "disposition", "rationale"))
                    or row["disposition"] not in {"map-candidate", "exclude-wp", "exclude-scope", "exclude-internal"}
                ):
                    raise ValueError(f"Invalid source review in {review_path}: {row}")
                if row["path"] in reviews:
                    raise ValueError(f"Duplicate source review: {row['path']}")
                reviews[row["path"]] = row
    changed = {path for path in base.keys() | target.keys() if base.get(path) != target.get(path)}
    stale = reviews.keys() - changed
    if stale:
        raise ValueError(f"Source reviews do not match changed paths: {sorted(stale)}")
    if args.require_review and changed - reviews.keys():
        raise ValueError(f"PHP paths without first-pass mappings: {sorted(changed - reviews.keys())}")
    writer = csv.writer(sys.stdout, lineterminator="\n")
    writer.writerow(("path", "change", "base_blob", "target_blob", "candidate", "review"))
    for path in sorted(base.keys() | target.keys()):
        before, after = base.get(path, ""), target.get(path, "")
        if before == after:
            continue
        change = "added" if not before else "removed" if not after else "modified"
        review = reviews.get(path)
        hint = review["candidate"] if review else candidate(path)
        status = "diff-reviewed-caller-review-required" if review else "semantic-review-required"
        writer.writerow((path, change, before, after, hint, status))


if __name__ == "__main__":
    main()
