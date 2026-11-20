# Sephora scraper (v1)

The Sephora source extracts product data from merchant pages. Run the batch scraper from the repository root:

```bash
uv run datascraper scrape sephora --input inputs/legacy/sephora_products_v2.csv --output outputs/runs/sephora_manual/products.csv --workers 4 --delay 8
```

This full discovery source package contains `extractors.py` (DOM extraction), `scraper.py` (single-product browser flow), and `scrape.py` (CSV batch orchestration). Price-only refresh uses the separate [v2 source](../../v2/sephora/README.md).

## Unavailable prices

Explicit “This item is temporarily out of stock.” or “This item is currently not available to ship to your shipping destination.” messages inside main/product regions produce `price=-1`, including when a price is still displayed. A missing price without those messages stays `N/A`; failures keep their existing status. No CSV columns change. Messages outside those regions or different merchant wording are not classified as unavailable.

Destination restrictions reflect the browser's current shipping destination; verify it is Canada before using these results for the Canadian catalog. The scraper does not infer the reason for a restriction.
