# YesStyle scraper (v1)

The YesStyle source extracts product data from merchant pages. Run the batch scraper from the repository root:

```bash
uv run datascraper scrape yesstyle --input inputs/legacy/yesstyle_products.csv --output outputs/runs/yesstyle_manual/products.csv --workers 5 --delay 5
```

This full discovery source package contains `extractors.py` (DOM extraction), `scraper.py` (single-product browser flow), and `scrape.py` (CSV batch orchestration). YesStyle currently extracts one image per product. Price-only refresh uses the separate [v2 source](../../v2/yesstyle/README.md).

## Brand URL discovery

Prepare a CSV with `brand,listingUrl` columns. Apify discovery and the local Playwright scraper remain separate commands so you can inspect the discovered URLs before scraping:

```bash
uv run datascraper discover yesstyle --input inputs/yesstyle/brand_pages.csv --output outputs/runs/yesstyle_skin1004/product_urls.csv --max-pages 300 --max-depth 3
uv run datascraper scrape yesstyle --input outputs/runs/yesstyle_skin1004/product_urls.csv --output outputs/runs/yesstyle_skin1004/products.csv --workers 2 --delay 5
uv run datascraper compare catalog --input outputs/runs/yesstyle_skin1004/products.csv --catalog outputs/catalog/master.csv --output-prefix outputs/runs/yesstyle_skin1004/comparison
```

`--max-pages` applies per brand and counts both listing and product pages. Set `APIFY_TOKEN` in the shell. Compact Apify manifests are saved beside the URL CSV under `apify/`; full page content stays in Apify. Pass `--dataset-id` to replay a dataset for a single brand seed. Inspect the URL CSV before scraping.

Discovery only follows and exports English (`/en/`) product pages. `--max-pages` is a crawl-page limit, not a product count; set it high enough for the listing, its pagination, and the product pages.

The discovery and product scrape commands log progress to the terminal and append to `run.log` beside each output CSV. Use `--log-level DEBUG` for Apify dataset page counts, URL filtering decisions, and additional Playwright navigation details. Default `INFO` logs run status and summary counts. Logs do not include the Apify token, ingredients, or full page content.

The comparison writes new products in the standard Clearup CSV schema. Existing and uncertain matches go to separate CSVs with a reason and candidate details. Clearup matching uses brand and name, so inspect capacity differences and uncertain names before import.

## Unavailable prices

Explicit “This item is temporarily out of stock.” or “This item is currently not available to ship to your shipping destination.” messages inside main/product regions produce `price=-1`, including when a price is still displayed. A missing price without those messages stays `N/A`; failures keep their existing status. No CSV columns change. Messages outside those regions or different merchant wording are not classified as unavailable.

Destination restrictions reflect the browser's current shipping destination; verify it is Canada before using these results for the Canadian catalog. The scraper does not infer the reason for a restriction.
