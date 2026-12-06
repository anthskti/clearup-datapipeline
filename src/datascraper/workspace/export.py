"""Validate reviewed batch rows and create import-ready CSV artifacts."""

from __future__ import annotations

import csv
import io
import math
import os
import re
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from datascraper.models import OUTPUT_FIELDS
from datascraper.taxonomy import ALL_SKIN_TYPES, normalize_product_identity_text
from datascraper.workspace.catalog import create_snapshot
from datascraper.workspace.review import _numeric_price, compare_snapshot

_CATEGORIES = {"cleanser", "toner", "essence", "serum", "eyecare", "moisturizer", "sunscreen", "other"}
_ARRAY_FIELDS = {"labels", "skinType", "imageUrls"}
_ROOT = Path(__file__).resolve().parents[3]


def _candidate(item: dict[str, Any], product_id: str | None) -> dict[str, Any] | None:
    if product_id is None:
        return None
    return next((candidate for candidate in item["candidates"] if candidate["product"]["id"] == product_id), None)


def _identity(row: dict[str, Any]) -> tuple[str, str]:
    return (normalize_product_identity_text(str(row.get("brand") or "")), normalize_product_identity_text(str(row.get("name") or "")))


def _scraped(row: dict[str, Any], field: str) -> Any:
    return next((value for key, value in row.items() if key.strip().casefold() == field.casefold()), "")


def _price_text(value: Any) -> str:
    parsed = _numeric_price(value)
    if parsed is None:
        return ""
    return format(parsed, "f") if hasattr(parsed, "as_tuple") else str(parsed)


def _missing(value: Any) -> bool:
    return value in (None, "", [], ()) or (isinstance(value, str) and value.strip().casefold() in {"n/a", "na", "none", "-"})


def _canonical_success(value: Any) -> bool:
    return str(value or "").strip().casefold() == "success"


def _row_output(data: dict[str, Any], item: dict[str, Any], decision: dict[str, Any]) -> dict[str, str]:
    scraped = item["scraped"]
    candidate = _candidate(item, decision.get("productId"))
    product = candidate["product"] if candidate else {}
    choices = decision.get("choices", {})
    out: dict[str, str] = {}
    current_price_listing = None
    if candidate and choices.get("price", "current") == "current":
        listings = candidate.get("merchantListings", [])
        if len(listings) == 1:
            current_price_listing = listings[0]
    for field in OUTPUT_FIELDS:
        if field == "status":
            out[field] = "success" if _canonical_success(_scraped(scraped, field)) else str(_scraped(scraped, field) or "")
            continue
        if field in {"merchant", "url"}:
            continue
        if field == "price" and current_price_listing:
            listing = current_price_listing
            price = _price_text(listing.get("price"))
            out[field] = "-1" if not price and listing.get("stock") is False else price
            continue
        if field == "price" and candidate and choices.get("price", "current") == "current":
            out[field] = _price_text(_scraped(scraped, "price"))
            continue
        chosen = choices.get(field, "current" if candidate else "scraped")
        value = _scraped(scraped, field) if chosen == "scraped" else product.get(field)
        scraped_skin_selected = (
            choices.get("skinType", "current" if candidate else "scraped") == "scraped"
            and not _missing(_scraped(scraped, "skinType"))
        )
        if field == "skinTypeSource" and choices.get(field, "current" if candidate else "scraped") == "scraped":
            value = _scraped(scraped, field) if scraped_skin_selected or not candidate else product.get(field)
        elif _missing(value):
            value = product.get(field) if candidate else value
        if field in _ARRAY_FIELDS:
            if field == "skinType":
                values = value if isinstance(value, (list, tuple)) else re.split(r"[|,;]", str(value or ""))
                normalized = []
                valid_skin_types = {item.casefold() for item in ALL_SKIN_TYPES}
                for entry in values:
                    skin_type = str(entry).strip()
                    if skin_type.casefold() in valid_skin_types:
                        skin_type = skin_type.casefold()
                    elif skin_type.casefold() == "n/a":
                        skin_type = "N/A"
                    if skin_type:
                        normalized.append(skin_type)
                out[field] = "|".join(normalized) or "N/A"
            elif isinstance(value, (list, tuple)):
                out[field] = "|".join(str(v) for v in value)
            else:
                out[field] = str(value or "")
        elif field == "price":
            out[field] = _price_text(value)
        elif field == "instructions" and isinstance(value, (list, tuple)):
            sentences = [str(v).strip() for v in value if str(v).strip()]
            out[field] = " ".join(sentence if sentence.endswith((".", "!", "?")) else sentence + "." for sentence in sentences)
        elif field == "averageRating" and _missing(value):
            out[field] = ""
        else:
            out[field] = str(value if value is not None else "")
    if current_price_listing:
        out["merchant"] = str(current_price_listing.get("merchant") or _scraped(scraped, "merchant") or "")
        out["url"] = str(current_price_listing.get("url") or _scraped(scraped, "url") or "")
    else:
        out["merchant"] = str(_scraped(scraped, "merchant") or "")
        out["url"] = str(_scraped(scraped, "url") or "")
    return out


def _row_reasons(data: dict[str, Any], item: dict[str, Any], decision: dict[str, Any]) -> list[str]:
    reasons: list[str] = []
    scraped = item["scraped"]
    product_id = decision.get("productId")
    candidate = _candidate(item, product_id)
    is_new = product_id is None
    if not _canonical_success(_scraped(scraped, "status")):
        reasons.append("scrape did not succeed")
    if not str(_scraped(scraped, "brand") or "").strip() or not str(_scraped(scraped, "name") or "").strip():
        reasons.append("brand and name are required")
    if any(str(_scraped(scraped, field) or "").strip().casefold() in {"n/a", "na", "-", "none"} for field in ("brand", "name")):
        reasons.append("brand and name must be real catalog values")
    if product_id is not None and candidate is None:
        reasons.append("selected product is not a candidate")
    if item["classification"] == "review" and item["candidates"] and decision.get("resolved") is not True:
        reasons.append("Choose a catalog match or explicitly treat this as new")
    row = _row_output(data, item, decision)
    if product_id is None:
        identity = _identity(row)
        colliders = [p for p in data["snapshot"]["products"] if _identity(p) == identity]
        if colliders:
            reasons.append("brand/name already exists in catalog; importer cannot target product id")
    elif candidate:
        duplicate_ids = [p["id"] for p in data["snapshot"]["products"] if _identity(p) == _identity(candidate["product"])]
        if len(duplicate_ids) > 1:
            reasons.append("duplicate catalog brand/name identity cannot be safely targeted by importer")
        listings = candidate.get("merchantListings", [])
        selected_price = decision.get("choices", {}).get("price", "current")
        if selected_price == "current" and len(listings) != 1:
            reasons.append("current price needs exactly one matching merchant listing")
    category = row.get("category", "").strip().casefold()
    if category not in _CATEGORIES:
        reasons.append("category is missing or not a supported category")
    for field in ("labels", "skinType", "imageUrls"):
        raw = row.get(field, "")
        values = [part.strip() for part in re.split(r"[|,;]", raw) if part.strip()]
        if field == "skinType" and any(v not in ALL_SKIN_TYPES and v != "N/A" for v in values):
            reasons.append("skinType contains an unsupported value")
        if field == "imageUrls":
            base = os.environ.get("R2_PUBLIC_BASE_URL", "").strip()
            if not base:
                reasons.append("R2_PUBLIC_BASE_URL is not configured")
            elif not values:
                reasons.append("at least one R2 image URL is required")
            else:
                try:
                    base_parts = urlsplit(base)
                    base_port = base_parts.port
                except ValueError:
                    reasons.append("R2_PUBLIC_BASE_URL must be a valid HTTPS base URL")
                    continue
                if base_parts.scheme != "https" or not base_parts.hostname or base_parts.username or base_parts.password:
                    reasons.append("R2_PUBLIC_BASE_URL must be an HTTPS base URL")
                base_path = base_parts.path.rstrip("/")
                for value in values:
                    try:
                        part = urlsplit(value)
                        port = part.port
                    except ValueError:
                        reasons.append("imageUrls contains an invalid URL")
                        break
                    if (part.scheme != "https" or part.hostname != base_parts.hostname or port != base_port or part.username
                            or part.password or not part.path.startswith(base_path + "/")):
                        reasons.append("imageUrls must be HTTPS URLs under the configured R2 public base")
                        break
    source = row.get("skinTypeSource", "").strip()
    if source not in {"inferred", "manual"}:
        reasons.append("skinTypeSource must be inferred or manual")
    if decision.get("choices", {}).get("skinType", "current" if candidate else "scraped") != decision.get("choices", {}).get("skinTypeSource", "current" if candidate else "scraped"):
        reasons.append("skinType and skinTypeSource must use the same value source")
    if candidate and candidate["product"].get("skinTypeSource") == "manual":
        if decision.get("choices", {}).get("skinType", "current") != "current" or decision.get("choices", {}).get("skinTypeSource", "current") != "current":
            reasons.append("manual skin type and provenance must remain current")
    if candidate:
        for locked in ("name", "brand"):
            if decision.get("choices", {}).get(locked, "current") != "current":
                reasons.append(f"{locked} is locked for catalog updates")
    if not _canonical_success(row.get("status")):
        reasons.append("export status must be success")
    try:
        price = float(_price_text(row.get("price", "")))
        if not math.isfinite(price) or (price < 0 and price != -1):
            raise ValueError
    except (ValueError, TypeError):
        reasons.append("price must be -1, zero, or a positive number")
    else:
        parsed_price = _numeric_price(row.get("price", ""))
        if parsed_price is not None and parsed_price > 0 and hasattr(parsed_price, "as_tuple") and parsed_price.as_tuple().exponent < -2:
            reasons.append("price must have at most two decimal places")
    rating = row.get("averageRating", "").strip()
    if rating:
        try:
            if not math.isfinite(float(rating)):
                raise ValueError
        except ValueError:
            reasons.append("averageRating must be finite")
    if is_new:
        # Exact collision is blocked above; also hold duplicate approved identities below.
        pass
    return reasons


def eligibility(data: dict[str, Any]) -> dict[str, list[str]]:
    by_id = {item["rowId"]: item for item in data["comparison"]["rows"]}
    decisions = data["decisions"]
    output = {row_id: _row_reasons(data, item, decisions.get(row_id, {})) for row_id, item in by_id.items()}
    approved = [(row_id, _row_output(data, by_id[row_id], decisions[row_id])) for row_id in output
                if decisions.get(row_id, {}).get("status") == "approved" and not output[row_id]]
    seen: dict[tuple[str, str], str] = {}
    for row_id, row in approved:
        key = _identity(row)
        if key in seen:
            output[row_id].append(f"conflicts with approved row {seen[key]} for the same brand/name")
            output[seen[key]].append(f"conflicts with approved row {row_id} for the same brand/name")
        else:
            seen[key] = row_id
    return output


def _atomic_csv(path: Path, rows: list[dict[str, str]]) -> str:
    path.parent.mkdir(parents=True, exist_ok=True)
    buffer = io.StringIO(newline="")
    writer = csv.DictWriter(buffer, fieldnames=OUTPUT_FIELDS, extrasaction="ignore")
    writer.writeheader()
    writer.writerows(rows)
    content = buffer.getvalue()
    temp = path.with_name(f".{path.name}.tmp")
    with temp.open("w", newline="", encoding="utf-8") as handle:
        handle.write(content)
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(temp, path)
    return content


class StaleReview(ValueError):
    code = "stale_review"


def export_batch(batch_id: str, revision: int) -> dict[str, Any]:
    from datascraper.workspace.batches import _atomic_json, _batch_dir, _load, _locked

    directory = _batch_dir(batch_id)
    with _locked(directory):
        data = _load(batch_id)
        if isinstance(revision, bool) or revision != data["revision"]:
            from datascraper.workspace.batches import RevisionConflict
            raise RevisionConflict("Batch changed; reload before exporting")
        fresh = create_snapshot()
        input_path = directory / "input.csv"
        if input_path.is_symlink() or not input_path.is_file() or input_path.resolve().parent != directory.resolve():
            raise ValueError("Batch input is unavailable")
        fresh_comparison = compare_snapshot(input_path, fresh)
        old_by_id = {r["rowId"]: r for r in data["comparison"]["rows"]}
        new_by_id = {r["rowId"]: r for r in fresh_comparison["rows"]}
        stale: list[str] = []
        for row_id, decision in data["decisions"].items():
            if decision.get("status") != "approved":
                continue
            before = old_by_id.get(row_id)
            after = new_by_id.get(row_id)
            if before is None or after is None:
                stale.append(row_id)
                continue
            product_id = decision.get("productId")
            if product_id is None:
                # Any newly discovered catalog candidate may change this from new to existing/review.
                old_products = {p["id"] for p in data["snapshot"]["products"]}
                new_products = {p["id"] for p in fresh["products"]}
                if (new_products - old_products and after["candidates"]
                        or before["candidates"] != after["candidates"]):
                    stale.append(row_id)
            else:
                if before["candidates"] != after["candidates"]:
                    stale.append(row_id)
        data["snapshot"] = fresh
        data["catalogSource"] = "live"
        data["comparison"] = fresh_comparison
        for row_id in stale:
            data["decisions"][row_id]["status"] = "pending"
        data["revision"] += 1
        from datetime import datetime, timezone
        data["updatedAt"] = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
        _atomic_json(directory / "batch.json", data)
        if stale:
            raise StaleReview("Catalog changed for approved rows; affected approvals were reset. Review again.")
        reasons = eligibility(data)
        approved_ids = [row_id for row_id, decision in data["decisions"].items() if decision.get("status") == "approved"]
        blocked = [row_id for row_id in approved_ids if reasons.get(row_id)]
        if blocked:
            raise ValueError("Approved rows are not exportable: " + ", ".join(blocked))
        output_rows = [_row_output(data, new_by_id[row_id], data["decisions"][row_id]) for row_id in approved_ids]
        filename = f"approved-{data['revision']}.csv"
        content = _atomic_csv(directory / "exports" / filename, output_rows)
        return {"filename": filename, "csv": content, "rowCount": len(output_rows)}
