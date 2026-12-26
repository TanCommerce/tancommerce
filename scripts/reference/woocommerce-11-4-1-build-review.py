"""Check first-pass review coverage of changed WooCommerce build/config blobs."""
import argparse
import csv
import json
import runpy
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CLASSIFY = runpy.run_path(str(ROOT / "scripts/reference/woocommerce-11-4-1-runtime-census.py"))["classify"]
PHP = runpy.run_path(str(ROOT / "scripts/reference/woocommerce-11-4-1-source-census.py"))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base-tree")
    parser.add_argument("--target-tree")
    args = parser.parse_args()
    def tree(path, tag):
        rows = json.loads(Path(path).read_text()) if path else PHP["plugin_tree"](tag)
        return {row["path"]: row["sha"] for row in rows if row["type"] == "blob"}
    base, target = tree(args.base_tree, "11.3.2"), tree(args.target_tree, "11.4.1")
    expected = {p for p in base.keys() | target.keys()
                if base.get(p) != target.get(p) and CLASSIFY(p)[0] == "build-or-configuration"}
    with (ROOT / "docs/woocommerce-parity/woo-11-4-1-build-review.csv").open(newline="") as file:
        rows = list(csv.DictReader(file))
    seen = set()
    for row in rows:
        path = row["path"]
        if path in seen or not row["rationale"].strip():
            raise ValueError(f"Duplicate or empty review: {path}")
        seen.add(path)
        if (row["base_blob"], row["target_blob"]) != (base.get(path, ""), target.get(path, "")):
            raise ValueError(f"Blob mismatch: {path}")
    if seen != expected:
        raise ValueError(f"Missing: {sorted(expected - seen)}; unexpected: {sorted(seen - expected)}")
    print(f"Verified {len(seen)} build/config first-pass mappings")


if __name__ == "__main__":
    main()
