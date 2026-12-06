"""Create and validate local Clearup catalog snapshots for review."""

from __future__ import annotations

import json
import math
import os
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from datascraper.storage.postgres import fetch_review_catalog


_PRODUCT_STRING_FIELDS = (
    "name", "brand", "category", "skinTypeSource", "country", "capacity", "ingredients"
)
_PRODUCT_ARRAY_FIELDS = ("labels", "skinType", "instructions", "imageUrls")
_PRODUCT_FIELDS = {
    "id", *_PRODUCT_STRING_FIELDS, *_PRODUCT_ARRAY_FIELDS,
    "price", "averageRating", "merchants",
}
_MERCHANT_FIELDS = {"id", "merchant", "url", "price", "stock", "region", "currency"}


def create_snapshot() -> dict[str, Any]:
    """Fetch the current catalog into a JSON-safe, versioned snapshot."""
    return {
        "schemaVersion": 1,
        "capturedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "products": fetch_review_catalog(),
    }


def write_json(path: Path, data: dict[str, Any]) -> None:
    """Write JSON atomically, failing if the destination already exists."""
    path = Path(path)
    serialized = json.dumps(data, ensure_ascii=False, indent=2, allow_nan=False) + "\n"
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary_path: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w", encoding="utf-8", dir=path.parent,
            prefix=f".{path.name}.", suffix=".tmp", delete=False,
        ) as temporary:
            temporary_path = Path(temporary.name)
            temporary.write(serialized)
            temporary.flush()
            os.fsync(temporary.fileno())
        os.link(temporary_path, path)
    finally:
        if temporary_path is not None:
            temporary_path.unlink(missing_ok=True)


def save_snapshot(snapshot: dict[str, Any], path: Path) -> None:
    """Validate and exclusively save a snapshot without replacing existing data."""
    _validate_snapshot(snapshot)
    write_json(path, snapshot)


def load_snapshot(path: Path) -> dict[str, Any]:
    """Load a snapshot and reject incompatible or malformed catalog data."""
    with Path(path).open(encoding="utf-8") as snapshot_file:
        snapshot = json.load(snapshot_file)
    _validate_snapshot(snapshot)
    return snapshot


def _validate_snapshot(snapshot: Any) -> None:
    if (
        not isinstance(snapshot, dict)
        or isinstance(snapshot.get("schemaVersion"), bool)
        or snapshot.get("schemaVersion") != 1
    ):
        raise ValueError("Unsupported or malformed catalog snapshot version")
    captured_at = snapshot.get("capturedAt")
    if not isinstance(captured_at, str):
        raise ValueError("Snapshot capturedAt must be an ISO timestamp")
    try:
        timestamp = datetime.fromisoformat(captured_at.replace("Z", "+00:00"))
    except ValueError as error:
        raise ValueError("Snapshot capturedAt must be an ISO timestamp") from error
    if timestamp.tzinfo is None or timestamp.utcoffset() is None:
        raise ValueError("Snapshot capturedAt must include a timezone")

    products = snapshot.get("products")
    if not isinstance(products, list):
        raise ValueError("Snapshot products must be a list")
    product_ids: set[str] = set()
    for product in products:
        if not isinstance(product, dict):
            raise ValueError("Each snapshot product must be an object")
        product_id = product.get("id")
        if not isinstance(product_id, str) or not product_id:
            raise ValueError("Each snapshot product must have a string id")
        if not _PRODUCT_FIELDS.issubset(product):
            raise ValueError(f"Product {product_id} is missing catalog fields")
        if product_id in product_ids:
            raise ValueError(f"Duplicate snapshot product id: {product_id}")
        product_ids.add(product_id)
        for field in _PRODUCT_STRING_FIELDS:
            if field in product and product[field] is not None and not isinstance(product[field], str):
                raise ValueError(f"Product {product_id} field {field} must be a string or null")
        for field in _PRODUCT_ARRAY_FIELDS:
            value = product.get(field)
            if value is not None and (
                not isinstance(value, list) or any(not isinstance(item, str) for item in value)
            ):
                raise ValueError(f"Product {product_id} field {field} must be a string array or null")
        for field in ("price", "averageRating"):
            value = product.get(field)
            if value is not None and (
                isinstance(value, bool) or not isinstance(value, (int, float))
                or not math.isfinite(value)
            ):
                raise ValueError(f"Product {product_id} field {field} must be a finite number or null")
        merchants = product.get("merchants")
        if not isinstance(merchants, list):
            raise ValueError(f"Product {product_id} merchants must be a list")
        for merchant in merchants:
            if not isinstance(merchant, dict) or set(merchant) != _MERCHANT_FIELDS:
                raise ValueError(f"Product {product_id} has a malformed merchant offer")
            for field in ("id", "merchant", "url"):
                if not isinstance(merchant[field], str):
                    raise ValueError(f"Merchant field {field} must be a string")
            for field in ("region", "currency"):
                if merchant[field] is not None and not isinstance(merchant[field], str):
                    raise ValueError(f"Merchant field {field} must be a string or null")
            price = merchant["price"]
            if price is not None and (
                isinstance(price, bool) or not isinstance(price, (int, float))
                or not math.isfinite(price)
            ):
                raise ValueError("Merchant price must be a finite number or null")
            if merchant["stock"] is not None and not isinstance(merchant["stock"], bool):
                raise ValueError("Merchant stock must be a boolean or null")
