#!/usr/bin/env python3
"""Inventory changed WooCommerce files outside the PHP source census."""
import argparse
import csv
from collections import Counter
from pathlib import Path
import runpy
import sys

php_census = runpy.run_path(str(Path(__file__).with_name("woocommerce-11-4-1-source-census.py")))


def classify(path):
    parts = path.split("/")
    name = parts[-1]
    if parts[0] == "assets" and name.endswith((".jpg", ".jpeg", ".png", ".webp")):
        return "reference-asset", "Reference asset"
    if parts[0] == "tests" or any(p in {"test", "tests", "__tests__", "stories", "__snapshots__"} for p in parts):
        return "test-or-example", "Reference evidence"
    if name.endswith((".md", ".txt")) or "changelog" in parts:
        return "documentation", "Documentation review"
    if parts[0] in {"client", "templates", "admin-screens", "src", "includes", "patterns", "assets"}:
        if name in {"package.json", "tsconfig.json", "Gruntfile.js"} or name.endswith(".config.js"):
            return "build-or-configuration", "Dependency and build review"
        if parts[:2] in (["client", "admin"], ["client", "legacy"]) and "marketplace" in parts:
            return "runtime", "INT-13"
        if "checkout" in path or "cart" in path:
            return "runtime", "CAT-022 / CAT-024 / PAY"
        if "stock" in path or "inventory" in path:
            return "runtime", "CAT-017 / MAIL-04"
        if "shipping" in path:
            return "runtime", "SHIP"
        if "tax" in path or "price" in path or "coupon" in path:
            return "runtime", "TAX / PRICE / CPN"
        if "product" in path or "variation" in path or "catalog" in path:
            return "runtime", "CAT"
        if "order" in path or "fulfillment" in path:
            return "runtime", "ORD"
        if "email" in path or "notification" in path:
            return "runtime", "MAIL"
        return "runtime", "Unclassified"
    if name in {"composer.json", "composer.lock", "package.json", "tsconfig.json"}:
        return "build-or-configuration", "Dependency and build review"
    if name == "woocommerce.php":
        return "runtime", "INT-13"
    return "build-or-configuration", "Dependency and build review"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base-tree")
    parser.add_argument("--target-tree")
    parser.add_argument("--summary", action="store_true")
    parser.add_argument("--require-runtime-review", action="store_true", help="Fail if a changed runtime path lacks a first-pass mapping")
    args = parser.parse_args()

    def read(path, tag):
        import json
        rows = json.loads(Path(path).read_text()) if path else php_census["plugin_tree"](tag)
        return {row["path"]: row["sha"] for row in rows if row["type"] == "blob"}

    base = read(args.base_tree, "11.3.2")
    target = read(args.target_tree, "11.4.1")
    review_dir = Path(__file__).resolve().parents[2] / "docs/woocommerce-parity"
    reviews = {}
    for review_path in sorted(review_dir.glob("woo-11-4-1-*-client-diff-review.csv")):
        with review_path.open(newline="") as file:
            for row in csv.DictReader(file):
                if not all(row.get(key, "").strip() for key in ("path", "candidate", "rationale")):
                    raise ValueError(f"Invalid runtime review: {row}")
                if row["path"] in reviews:
                    raise ValueError(f"Duplicate runtime review: {row['path']}")
                reviews[row["path"]] = row
    changed_runtime = {
        path for path in base.keys() | target.keys()
        if base.get(path) != target.get(path)
        and not (path.startswith(("src/", "includes/")) and path.endswith(".php"))
        and classify(path)[0] == "runtime"
    }
    if reviews.keys() - changed_runtime:
        raise ValueError("Runtime reviews include unchanged or non-runtime paths")
    missing = changed_runtime - reviews.keys()
    if args.require_runtime_review and missing:
        raise ValueError(f"Runtime paths without first-pass mappings: {sorted(missing)}")
    counts = Counter()
    writer = csv.writer(sys.stdout, lineterminator="\n")
    if not args.summary:
        writer.writerow(("path", "change", "base_blob", "target_blob", "kind", "candidate", "review"))
    for path in sorted(base.keys() | target.keys()):
        before, after = base.get(path, ""), target.get(path, "")
        if before == after or (path.startswith(("src/", "includes/")) and path.endswith(".php")):
            continue
        kind, candidate = classify(path)
        counts[kind] += 1
        review = reviews.get(path)
        if review:
            candidate = review["candidate"]
        status = ("diff-reviewed-caller-review-required" if review else
                  "semantic-review-required" if kind == "runtime" else "context-review-only")
        if not args.summary:
            writer.writerow((path, "added" if not before else "removed" if not after else "modified",
                             before, after, kind, candidate, status))
    if args.summary:
        for kind, count in sorted(counts.items()):
            print(f"{kind}: {count}")


if __name__ == "__main__":
    main()
