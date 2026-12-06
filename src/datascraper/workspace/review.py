"""Conservative, read-only review comparison against a catalog snapshot."""

import csv
import re
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Any

from datascraper.pipeline.discovery import _identity, _normalized_url, find_catalog_candidates
from datascraper.taxonomy import normalize_product_capacity

_REQUIRED_HEADERS = {"brand", "name", "status"}
_ARRAY_FIELDS = {"labels", "skinType", "imageUrls", "instructions"}
_MISSING_CAPACITIES = {"", "n/a", "na", "-", "none", "0ml", "0.0ml"}
_MISSING_IDENTITY = {"", "n/a", "na", "-", "none"}
_PRODUCT_FIELDS = (
    "name", "brand", "category", "labels", "skinType", "skinTypeSource", "country", "capacity",
    "price", "instructions", "ingredients", "imageUrls", "averageRating",
)


def _read_raw_csv(path: Path) -> list[dict[str, str]]:
    if not path.exists():
        raise FileNotFoundError(f"CSV not found: {path}")
    try:
        with path.open(newline="", encoding="utf-8-sig") as handle:
            reader = csv.DictReader(handle, strict=True)
            headers = reader.fieldnames
            return _read_csv_records(reader, headers, path)
    except csv.Error as exc:
        raise ValueError(f"Malformed CSV: {exc}") from exc


def _read_csv_records(reader: csv.DictReader, headers: list[str] | None, path: Path) -> list[dict[str, str]]:
    if not headers or any(not header.strip() for header in headers):
        raise ValueError(f"CSV has no header row: {path}")
    folded = [header.strip().casefold() for header in headers]
    if len(folded) != len(set(folded)):
        raise ValueError(f"CSV has duplicate headers: {path}")
    missing = _REQUIRED_HEADERS - set(folded)
    if missing:
        raise ValueError(f"CSV missing required headers: {', '.join(sorted(missing))}")
    rows = []
    for record_number, row in enumerate(reader, start=2):
        if None in row or any(value is None for value in row.values()):
            raise ValueError(f"Malformed CSV row {record_number}: column count does not match header")
        rows.append({str(key): (value if value is not None else "") for key, value in row.items()})
    return rows


def _value(record: dict[str, Any], field: str) -> Any:
    for key, value in record.items():
        if key.strip().casefold() == field.casefold():
            return value
    return None


def _comparable(field: str, value: Any) -> Any:
    if value is None:
        return None
    if field == "price":
        return _numeric_price(value)
    if field == "averageRating":
        return _numeric_decimal(value)
    if field == "capacity":
        normalized = normalize_product_capacity(str(value))
        return None if normalized in _MISSING_CAPACITIES else normalized
    if field in _ARRAY_FIELDS:
        if isinstance(value, list):
            parts = [str(item) for item in value if str(item).strip()]
        elif field in {"imageUrls", "instructions"}:
            parts = str(value).split("|")
        else:
            parts = re.split(r"[|,;]", str(value))
        if field == "imageUrls":
            return [part.strip() for part in parts if part.strip()]
        if field == "instructions":
            return re.findall(r"\w+", " ".join(parts).casefold())
        return [part.strip().casefold() for part in parts if part.strip()]
    return str(value).strip().casefold()


def _numeric_price(value: Any) -> Decimal | str | None:
    if value is None or not str(value).strip():
        return None
    text = str(value).strip().replace(",", "")
    text = re.sub(r"^(?:CAD|CA\$|C\$|\$)\s*", "", text, flags=re.IGNORECASE)
    text = re.sub(r"\s*(?:CAD|CA\$|C\$)$", "", text, flags=re.IGNORECASE)
    return _numeric_decimal(text)


def _numeric_decimal(value: Any) -> Decimal | str | None:
    if value is None or not str(value).strip():
        return None
    text = str(value).strip().replace(",", "")
    try:
        number = Decimal(text)
        return number if number.is_finite() else text.casefold()
    except InvalidOperation:
        return text.casefold()


def _merchant_matches(row: dict[str, str], product: dict[str, Any]) -> list[dict[str, Any]]:
    listings = product.get("merchants") or []
    row_url = _normalized_url(row.get("url", ""))
    merchant = (row.get("merchant") or "").strip().casefold()
    eligible = [
        listing for listing in listings
        if str(listing.get("region") or "").strip().casefold() in {"ca", "canada"}
        and str(listing.get("currency") or "").strip().upper() == "CAD"
    ]
    url_matches = [listing for listing in eligible if row_url and _normalized_url(str(listing.get("url") or "")) == row_url]
    if url_matches:
        return url_matches
    if not merchant:
        return []
    return [listing for listing in eligible if str(listing.get("merchant") or "").strip().casefold() == merchant]


def _canonical_row(row: dict[str, str]) -> dict[str, str]:
    return {key.strip().casefold(): value.strip() for key, value in row.items()}


def _capacity_key(value: Any) -> str:
    normalized = normalize_product_capacity(str(value or ""))
    return "" if normalized in _MISSING_CAPACITIES else normalized


def _identity_missing(value: Any) -> bool:
    return str(value or "").strip().casefold() in _MISSING_IDENTITY


def _snapshot_catalog(snapshot: dict[str, Any]) -> list[dict[str, str]]:
    catalog = []
    for index, product in enumerate(snapshot.get("products", [])):
        merchant_urls = "|".join(str(item.get("url") or "") for item in product.get("merchants", []))
        catalog.append({
            "name": str(product.get("name") or ""), "brand": str(product.get("brand") or ""),
            "capacity": str(product.get("capacity") or ""), "url": "", "merchantUrls": merchant_urls,
            "_snapshot_index": str(index),
        })
    return catalog


def _differences(row: dict[str, str], product: dict[str, Any], listings: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    differences: dict[str, dict[str, Any]] = {}
    for field in _PRODUCT_FIELDS:
        current = product.get(field)
        scraped = _value(row, field)
        # Price belongs to a matching merchant listing, never the aggregate product.
        if field == "price":
            if len(listings) != 1:
                continue
            current = listings[0].get("price")
        if _comparable(field, current) != _comparable(field, scraped):
            differences[field] = {"current": current, "scraped": scraped}
    return differences


def compare_snapshot(input_csv: Path, snapshot: dict[str, Any]) -> dict[str, Any]:
    """Compare scraped records to a captured catalog without mutating either input."""
    if snapshot.get("schemaVersion") != 1 or not isinstance(snapshot.get("products"), list):
        raise ValueError("Unsupported or malformed catalog snapshot")
    rows = _read_raw_csv(input_csv)
    products = snapshot["products"]
    catalog = _snapshot_catalog(snapshot)
    output_rows = []
    counts = {"new": 0, "existing": 0, "review": 0}

    for row_id, row in enumerate(rows, start=1):
        normalized_row = _canonical_row(row)
        if _identity_missing(normalized_row.get("brand")):
            normalized_row["brand"] = ""
        if _identity_missing(normalized_row.get("name")):
            normalized_row["name"] = ""
        brand, name, _ = _identity(normalized_row)
        capacity = _capacity_key(normalized_row.get("capacity", ""))
        candidates_by_type = find_catalog_candidates(normalized_row, catalog)
        indices = []
        for group in ("url", "brand_name", "name_other_brand", "fuzzy_brand"):
            for candidate in candidates_by_type[group]:
                index = int(candidate["_snapshot_index"])
                if index not in indices:
                    indices.append(index)
        candidate_products = [products[index] for index in indices]
        candidate_details = []
        for product in candidate_products:
            matches = _merchant_matches(normalized_row, product)
            candidate_details.append({
                "product": product,
                "merchantListings": matches,
                "differences": _differences(row, product, matches),
            })

        if not brand or not name:
            classification, reason = "review", "missing_brand_or_name"
        elif normalized_row.get("status", "").casefold() != "success":
            classification, reason = "review", "scrape_not_successful"
        elif not candidate_products:
            classification, reason = "new", "no_candidate"
        else:
            url_matches = candidates_by_type["url"]
            same_identity = [
                product for product in candidate_products
                if _identity({"brand": product.get("brand", ""), "name": product.get("name", ""), "capacity": product.get("capacity", "")})[:2] == (brand, name)
            ]
            identities = {
                _identity({"brand": product.get("brand", ""), "name": product.get("name", ""), "capacity": product.get("capacity", "")})[:2]
                for product in candidate_products
            }
            if len(url_matches) > 1:
                classification, reason = "review", "url_collision"
            elif len(same_identity) > 1:
                classification, reason = "review", "duplicate_product_identity"
            elif len(identities) > 1:
                classification, reason = "review", "ambiguous_product_match"
            elif same_identity:
                current_capacity = _capacity_key(same_identity[0].get("capacity", ""))
                if not capacity or not current_capacity:
                    classification, reason = "review", "capacity_missing"
                elif capacity != current_capacity:
                    classification, reason = "review", "capacity_conflict"
                else:
                    classification, reason = "existing", "same_brand_name_and_capacity"
            elif url_matches:
                classification, reason = "review", "url_capacity_or_identity_conflict"
            elif candidates_by_type["name_other_brand"]:
                classification, reason = "review", "same_name_different_brand"
            else:
                classification, reason = "review", "similar_name_same_brand"

        counts[classification] += 1
        output_rows.append({
            "rowId": str(row_id), "scraped": row, "classification": classification,
            "reason": reason, "candidates": candidate_details,
        })

    return {
        "schemaVersion": 1,
        "snapshotCapturedAt": snapshot.get("capturedAt"),
        "counts": counts,
        "rows": output_rows,
    }
