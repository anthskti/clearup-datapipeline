# Product Data Scraper for Clearup

Quick command reference: [CHEATSHEET.md](CHEATSHEET.md). Amazon offer flow and CSV handoff: [PHASE5_AMAZON_PIPELINE.md](PHASE5_AMAZON_PIPELINE.md).

This repository is a compliment to [Clearup.skin](https://www.clearup.skin)([repo](https://github.com/anthskti/Clearup)).

Currently focuses on these retail stores:

1. [YesStyle v1](src/datascraper/sources/v1/yesstyle/README.md) — full discovery scraper; drawback: skin types are inconsistent.
2. [Sephora v1](src/datascraper/sources/v1/sephora/README.md) — full discovery scraper; drawback: doesn't state country.
3. [YesStyle v2](src/datascraper/sources/v2/yesstyle/README.md), [Sephora v2](src/datascraper/sources/v2/sephora/README.md), and [Amazon.ca v2](src/datascraper/sources/v2/amazon/README.md) — stored-URL price refresh scrapers.
4. [Amazon.ca v3](src/datascraper/sources/v3/amazon/README.md) — offer discovery for existing Clearup products.

General Pipeline:

1. Playwright: handles interaction and navigation throughout website.
2. Beautiful Soup: handles getting the data.

Generally gets this product information line:
name,brand,category,labels,skinType,country,capacity,price,instructions,ingredients,imageUrls,averageRating,url,merchant,status,skinTypeSource

## Setup

Need python and uv (package manager) installed.

```bash
uv sync
```

Scrape a merchant from an input CSV:

```bash
uv run datascraper scrape yesstyle --input inputs/legacy/yesstyle_products.csv --output outputs/runs/yesstyle_manual/products.csv --workers 5 --delay 5
uv run datascraper scrape sephora --input inputs/legacy/sephora_products_v2.csv --output outputs/runs/sephora_manual/products.csv --workers 4 --delay 8
```

Use `uv run datascraper --help` or `uv run datascraper scrape --help` for options. `datascraper scrape` uses the full v1 sources; `datascraper refresh prices` uses the price-only v2 sources. The discovery output schema is in `datascraper.models`.

## Local product review UI

The local review app uses Bun, Next.js App Router, React, TypeScript, and Tailwind,
following Clearup's frontend conventions. It starts local scrapes and lets you
review their results against Clearup before exporting approved product data.

```bash
bun --cwd frontend install
bun --cwd frontend run dev
```

Open `http://127.0.0.1:3001`. The app listens on loopback only. Python and `uv`
must be available on the server's PATH. Set `CLEARUP_DATABASE_URL` and
`CLEARUP_DB_CA_CERT` in the launching shell to read the current catalog, and
`R2_PUBLIC_BASE_URL` to validate import-ready image URLs. The UI's Python commands
automatically load the repo-root gitignored `.env`; `frontend/.env` is not needed.
Already exported shell settings take precedence. Credentials remain server-side.
Standalone CLI commands still require exported settings or `uv run --env-file .env`.

1. Open **Scrape products** (`/runs`), choose YesStyle or Sephora, and enter the
   products to fetch. YesStyle accepts brand/product names or product URLs;
   Sephora accepts Canadian product URLs. Run names are optional.
2. Click **Start scrape** and follow its saved progress and logs. One UI scrape
   runs at a time. The background process continues if you close the browser or
   restart the frontend; a stopped process is marked interrupted when detected.
   Your computer must stay running for scraping to continue.
3. Use **Retry failed or unfinished** for a separate linked attempt containing only
   unsuccessful inputs. Original results and successful rows are retained.
4. Click **Review results** on a finished run with successful products. This
   copies its results into a review batch. You can also upload an existing
   **Product data file (.csv)** directly on **Review products**. A saved Clearup
   catalog JSON can be supplied under the advanced option for offline review;
   otherwise the app reads the current catalog using the read-only connection.
5. Select a product and a catalog match, then choose current or scraped values.
   Choices save immediately. Approve, skip, or leave each row pending.
6. Reopen any batch from the sidebar to resume. Inputs and decisions are stored
   under `outputs/workspace/batches/`; changing the original CSV has no effect.
7. Export approved rows as a complete Clearup import CSV. Export always reads
   a fresh live catalog, including for batches started from an uploaded snapshot.
   Changed products reopen for review before export. Failed or unprepared rows
   cannot be approved; new rows still need enrichment provenance and R2 images
   from the existing preparation commands.

Existing product names/brands and manually curated skin types are preserved.
The app never imports into Clearup or uploads images. CSV handoff remains manual;
catalog changes after export still need checking before an eventual import.

Scrape attempts live under `outputs/workspace/runs/<run-id>/`: the input CSV,
scraped `products.csv`, logs, and a `run.json` record. Completed, partially
successful, failed, and interrupted runs stay in history. Progress counts come
from saved result rows, not merely the command's exit code. Review batches are
separate copies, so retrying cannot change products you are already reviewing.
YesStyle name searches still use the first search result; verify the merchant
page and size during review. Skin-type enrichment and R2 preparation continue
to use their existing commands.

Frontend checks: `bun --cwd frontend run test`, `bun --cwd frontend run lint`,
and `bun --cwd frontend run build`.

## Local product review bridge

The browser app calls this Python JSON bridge through thin Next.js API routes.
No Python web server or new Python dependencies are required. Existing scraper
commands and Clearup CSV import fields are unchanged.

With `CLEARUP_DATABASE_URL` and `CLEARUP_DB_CA_CERT` set as described under price
refresh, capture the catalog using the existing read-only role:

```bash
uv run python -m datascraper.workspace snapshot --output outputs/workspace/sample/catalog.json
uv run python -m datascraper.workspace compare --input outputs/runs/yesstyle_manual/products.csv --snapshot outputs/workspace/sample/catalog.json --output outputs/workspace/sample/comparison.json
```

Relative paths resolve from this repository's root. Output files are created
exclusively: use a new filename for a new snapshot or comparison. Comparison
works offline against a saved snapshot; it does not fetch newer Clearup values.

Snapshots contain `schemaVersion`, `capturedAt`, and `products`, including product
IDs, native array/null values, and nested merchant offers. Products without offers
are included. The snapshot contains catalog data only, never database credentials.

The comparison returns `counts` and `rows`. Each row has a stable record number
(`rowId` within this input), the original `scraped` values, a `classification`
(`new`, `existing`, or `review`), a `reason`, and all plausible `candidates`.
Each candidate includes its full catalog `product`, matching `merchantListings`,
and field `differences` containing `current` and `scraped` values. Prices are
compared only against an unambiguous matching CA/CAD merchant offer, never the
product's aggregate price. Duplicate identities, missing/conflicting capacities,
and unsuccessful scrapes remain for review. No values are merged or approved.

Successful commands emit one JSON value on stdout; `snapshot` returns its saved
path, timestamp, and product count, while `compare` returns the full comparison
(even when `--output` is used). Runtime failures emit `{"error":{"code":...,"message":...}}`
on stderr with a nonzero exit code. Argument usage errors use standard argparse
messages. Neither command writes to Clearup, uploads images, or changes its inputs.

## Discover YesStyle products from brand pages

Create a seed CSV with `brand,listingUrl` columns. The bounded Apify crawl writes a separate `brand,url` CSV; inspect it before passing it to the local Playwright scraper. `--max-pages` applies to each brand URL. Set `APIFY_TOKEN` in the shell; the CLI does not load `.env` automatically. Compact run manifests are saved beside the URL CSV under `apify/`, with dataset IDs for replay. Full page content remains in Apify.

```bash
uv run datascraper discover yesstyle --input inputs/yesstyle/brand_pages.csv --output outputs/runs/yesstyle_skin1004/product_urls.csv --max-pages 300 --max-depth 3
uv run datascraper scrape yesstyle --input outputs/runs/yesstyle_skin1004/product_urls.csv --output outputs/runs/yesstyle_skin1004/products.csv --workers 2 --delay 5
uv run datascraper compare catalog --input outputs/runs/yesstyle_skin1004/products.csv --catalog outputs/catalog/master.csv --output-prefix outputs/runs/yesstyle_skin1004/comparison
```

Both YesStyle commands write terminal logs and append to `run.log` beside their output. `INFO` is the default; add `--log-level DEBUG` to either command for per-page and URL filtering details. The product scrape logs navigation status and whether key fields were found, without logging ingredients or full page content.

The URL CSV is a visible checkpoint: inspect or edit it before scraping, and rerun the scraper independently. The crawl limit includes listing and product pages, so check the discovered/scraped row count against the brand listing. The comparison writes `_new.csv`, `_existing.csv`, and `_review.csv`; only `_new.csv` has the normal Clearup product import fields. Review the other two before importing, and make sure `outputs/catalog/master.csv` is current.

## Discover Amazon.ca offers for existing products

Amazon discovery reads a product worklist through the read-only Clearup database connection, skips products that already have an Amazon.ca link, then uses Playwright Chromium to search Amazon.ca once per product and match the top 5 result cards on brand, name, and size. Set `CLEARUP_DATABASE_URL` and `CLEARUP_DB_CA_CERT` as described under price refresh. Bound each run with `--brand`, `--limit`, or both:

```bash
uv run datascraper discover amazon-offers --brand "SKIN1004" --limit 5 --output-prefix outputs/runs/amazon_skin1004/discovery
```

Each run writes `_offers.csv`, `_review.csv`, `_candidates.csv`, and `_unmatched.csv`, and updates the cumulative log `outputs/catalog/amazon_offers_master.csv`. Review `review` rows by hand and approve them by editing the master (see the [v3 README](src/datascraper/sources/v3/amazon/README.md)). Discovery does not set stock; `refresh prices` owns price and stock afterwards.

## Enrich product skin types locally

Install and start Ollama, then download the default model once:

```bash
ollama pull gemma4:12b-mlx
```

The local model infers skin types from the product name, category, and ingredients. Override the default with `--model` if needed. The input file is never modified, so compare the output against the original regex-based `skinType` values:

```bash
uv run datascraper enrich skin-types --input outputs/catalog/master.csv --output outputs/catalog/master_skin_types_sample.csv --limit 5
uv run datascraper enrich skin-types --input outputs/catalog/master.csv --output outputs/catalog/master_skin_types.csv
```

Inference is restricted to `ALL_SKIN_TYPES`; insufficient evidence produces `N/A`. The model considers the overall product purpose and formula, does not infer suitability from a single ingredient or marketing phrase, and should omit uncertain skin types. Product name, category, and ingredients are sent as structured data; the model is instructed to return only a JSON label array. The result is validated locally against the allowed taxonomy. Rows marked `skinTypeSource=manual` or `inferred` are skipped on reruns. Legacy rows without provenance are inferred once, even when they already contain a scraped skin type. The output adds the internal `skinTypeSource` field; Clearup must retain that field for manual edits and rerun-skipping to work end to end. This repository does not write to Clearup.

For later runs, use the latest enriched/import-export CSV as `--input`; reusing the original source CSV (without `skinTypeSource`) will intentionally trigger inference again. Keep the original CSV separately to compare model results with the regex values.

Once the legacy catalog is enriched, keep `outputs/catalog/master.csv` as the ongoing full catalog. Append reviewed new products with blank `skinTypeSource`, run enrichment to a separate candidate CSV, and promote that candidate after review. The [cheatsheet](CHEATSHEET.md) shows the full command sequence.

## Refresh merchant prices

The refresh command reads merchant listings from Clearup using a dedicated read-only PostgreSQL role, then writes successful price results to a separate five-column CSV. It does not update Clearup:

```bash
export CLEARUP_DATABASE_URL='postgresql://...session-pooler-connection...'
export CLEARUP_DB_CA_CERT='/path/to/supabase-prod-ca.crt'
uv run datascraper refresh prices --limit 5 --output outputs/refresh/price_refresh.csv
```

Use the exact session-pooler connection details from Supabase and a role limited to `SELECT` on `products`, `product_merchants`, and `merchants`. The connection verifies TLS and the server certificate/hostname using the configured CA. If `.env` is used, source it in the shell before running the command. The CSV columns are `brand,name,price,merchant,stock`; failed, unsupported, and duplicate brand/name/merchant listings are omitted and counted in the log, so a failed scrape cannot replace a stored price. `stock` is `true` whenever a price was found. Amazon.ca reads the price from the saved product URL; a loaded page with no price is reported as `price=-1,stock=false` (out of stock), and Clearup should treat `-1` as no price. YesStyle, Sephora, and Amazon.ca are supported.

Before the Amazon.ca links are imported into Clearup, `uv run datascraper refresh prices --master --limit 5 --output outputs/refresh/amazon_refresh.csv` refreshes the `matched` rows of `outputs/catalog/amazon_offers_master.csv` instead of reading the database, and writes the new prices (and `updatedAt`) back to the master as a log.

## Product images

Create an R2 bucket separately in Cloudflare, enable public access through a custom domain, and create an access key with permission for that bucket. Set `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`, and `R2_PUBLIC_BASE_URL` in the shell environment before uploading. A local `.env` must be sourced by the shell; the CLI does not load it automatically.

Convert a scraper CSV into an import CSV containing R2 URLs:

```bash
uv run datascraper images ingest --input outputs/runs/yesstyle_skin1004/products.csv --output outputs/runs/yesstyle_skin1004/image_import.csv --dry-run
uv run datascraper images ingest --input outputs/runs/yesstyle_skin1004/products.csv --output outputs/runs/yesstyle_skin1004/image_import.csv
```

The dry run lists planned object keys without downloading or uploading images and does not write the output CSV.

Backfill the merged dataset (resumable; progress is stored under ignored `outputs/`):

```bash
uv run datascraper backfill images --input outputs/catalog/master_skin_types.csv --output outputs/catalog/r2_backfill.csv --dry-run
uv run datascraper backfill images --input outputs/catalog/master_skin_types.csv --output outputs/catalog/r2_backfill.csv
```

R2 product keys use a SHA-256 digest of the trimmed, lowercased `brand::name` identity, followed by the image position and source-URL digest. Scraper CSVs retain their original merchant image URLs; the derived import CSV contains R2 URLs and only includes successful rows with images. Unsuccessful and imageless rows are skipped so they cannot clear existing images. Ingest continues through the batch after an image error and logs `processed`, `skipped`, and `failed` row counts; if any eligible row fails, it does not write a new output CSV. Completed uploads are resumable on rerun.

To update the complete catalog with an image ingest CSV, run `uv run datascraper catalog apply-images --input outputs/catalog/master_skin_types.csv --images outputs/catalog/r2_backfill.csv --output outputs/catalog/master_candidate.csv`. It copies only `imageUrls` on unique, case-insensitive brand/name matches and retains every input row. Duplicate matches stay unchanged for manual review. In future, ingest images from new-product batches rather than passing an R2-backed master through image ingest again.

Author: Anthony Pham
Created: February 17, 2026
Last Updated: October 7, 2026
