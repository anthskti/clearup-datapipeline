"""Local, revisioned persistence for product review batches."""

from __future__ import annotations

import csv
import fcntl
import json
import os
import re
import tempfile
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator

from datascraper.models import OUTPUT_FIELDS
from datascraper.workspace.catalog import _validate_snapshot, create_snapshot
from datascraper.workspace.review import compare_snapshot

_ROOT = Path(__file__).resolve().parents[3]
_BATCH_ROOT = _ROOT / "outputs" / "workspace" / "batches"
_UUID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$")


def _now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _batch_dir(batch_id: str) -> Path:
    if any(path.is_symlink() for path in (_ROOT / "outputs", _ROOT / "outputs" / "workspace", _BATCH_ROOT)):
        raise ValueError("Invalid batch storage path")
    if not isinstance(batch_id, str) or not _UUID.fullmatch(batch_id):
        raise ValueError("Invalid batch id")
    path = _BATCH_ROOT / batch_id
    if path.is_symlink() or path.resolve().parent != _BATCH_ROOT.resolve():
        raise ValueError("Invalid batch path")
    return path


def _atomic_json(path: Path, data: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temp_name = tempfile.mkstemp(prefix=f".{path.name}.", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(data, handle, ensure_ascii=False, indent=2, allow_nan=False)
            handle.write("\n")
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temp_name, path)
    finally:
        Path(temp_name).unlink(missing_ok=True)


@contextmanager
def _locked(directory: Path) -> Iterator[None]:
    if not directory.is_dir() or directory.is_symlink():
        raise FileNotFoundError("Batch not found")
    lock_path = directory / ".lock"
    with lock_path.open("a+b") as handle:
        fcntl.flock(handle.fileno(), fcntl.LOCK_EX)
        yield


def _load(batch_id: str) -> dict[str, Any]:
    path = _batch_dir(batch_id) / "batch.json"
    if path.is_symlink() or not path.is_file():
        raise FileNotFoundError("Batch not found")
    with path.open(encoding="utf-8") as handle:
        data = json.load(handle)
    return data


def _summary(data: dict[str, Any]) -> dict[str, Any]:
    comparison = data["comparison"]
    decisions = data["decisions"]
    approved = sum(d.get("status") == "approved" for d in decisions.values())
    skipped = sum(d.get("status") == "skipped" for d in decisions.values())
    return {
        "id": data["id"], "name": data["name"], "createdAt": data["createdAt"],
        "updatedAt": data["updatedAt"], "revision": data["revision"],
        "catalogSource": data["catalogSource"], "snapshotCapturedAt": data["snapshot"]["capturedAt"],
        "counts": comparison["counts"], "approvedCount": approved, "skippedCount": skipped,
        "totalCount": len(comparison["rows"]),
    }


def _detail(data: dict[str, Any]) -> dict[str, Any]:
    from datascraper.workspace.export import eligibility

    return {**_summary(data), "comparison": data["comparison"], "decisions": data["decisions"],
            "eligibility": eligibility(data)}


def list_batches() -> dict[str, Any]:
    _BATCH_ROOT.mkdir(parents=True, exist_ok=True)
    batches = []
    for path in _BATCH_ROOT.iterdir():
        if not path.is_dir() or path.is_symlink() or not _UUID.fullmatch(path.name):
            continue
        try:
            batches.append(_summary(_load(path.name)))
        except (OSError, ValueError, KeyError, json.JSONDecodeError):
            continue
    batches.sort(key=lambda item: item["createdAt"], reverse=True)
    return {"batches": batches}


def create_batch(payload: dict[str, Any]) -> dict[str, Any]:
    name = payload.get("name")
    csv_text = payload.get("csv")
    if not isinstance(name, str) or not name.strip():
        raise ValueError("name must be a non-empty string")
    if not isinstance(csv_text, str) or not csv_text:
        raise ValueError("csv must be a non-empty string")
    # Validate and compare exactly the bytes copied into the immutable input.
    rows_text = csv_text.encode("utf-8")
    try:
        import io
        decoded_rows = list(csv.DictReader(io.StringIO(rows_text.decode("utf-8-sig"), newline="")))
    except (UnicodeDecodeError, csv.Error) as exc:
        raise ValueError("Invalid CSV") from exc
    if not decoded_rows:
        raise ValueError("CSV must contain at least one data row")
    snapshot = payload.get("snapshot")
    source = "snapshot" if snapshot is not None else "live"
    if snapshot is None:
        snapshot = create_snapshot()
    if not isinstance(snapshot, dict):
        raise ValueError("snapshot must be an object")
    _validate_snapshot(snapshot)
    batch_id = str(uuid.uuid4())
    directory = _batch_dir(batch_id)
    directory.mkdir(parents=True, exist_ok=False)
    (directory / "input.csv").write_bytes(rows_text)
    (directory / "input.csv").chmod(0o444)
    comparison = compare_snapshot(directory / "input.csv", snapshot)
    decisions: dict[str, dict[str, Any]] = {}
    for item in comparison["rows"]:
        unresolved = item["classification"] == "review" and bool(item["candidates"])
        decisions[item["rowId"]] = {
            "status": "pending", "productId": None, "resolved": not unresolved,
            "choices": {field: "scraped" for field in OUTPUT_FIELDS},
        }
        if item["classification"] == "existing" and len(item["candidates"]) == 1:
            candidate = item["candidates"][0]
            decisions[item["rowId"]] = {
                "status": "pending", "productId": candidate["product"]["id"], "resolved": True,
                "choices": {field: "current" for field in OUTPUT_FIELDS},
            }
    now = _now()
    data = {"id": batch_id, "name": name.strip(), "createdAt": now, "updatedAt": now,
            "revision": 1, "catalogSource": source, "snapshot": snapshot,
            "comparison": comparison, "decisions": decisions}
    _atomic_json(directory / "batch.json", data)
    return _detail(data)


def get_batch(batch_id: str) -> dict[str, Any]:
    return _detail(_load(batch_id))


def decide_batch(batch_id: str, payload: dict[str, Any]) -> dict[str, Any]:
    directory = _batch_dir(batch_id)
    with _locked(directory):
        data = _load(batch_id)
        revision = payload.get("revision")
        if isinstance(revision, bool) or revision != data["revision"]:
            raise RevisionConflict("Batch changed; reload before saving")
        row_id = payload.get("rowId")
        row_item = next((r for r in data["comparison"]["rows"] if r["rowId"] == row_id), None)
        if row_item is None:
            raise ValueError("Unknown rowId")
        decision = payload.get("decision")
        if not isinstance(decision, dict) or not isinstance(decision.get("status"), str) or decision.get("status") not in {"pending", "approved", "skipped"}:
            raise ValueError("decision.status must be pending, approved, or skipped")
        product_id = decision.get("productId")
        if product_id is not None and not isinstance(product_id, str):
            raise ValueError("decision.productId must be a string or null")
        choices = decision.get("choices", {})
        if not isinstance(choices, dict) or set(choices) - set(OUTPUT_FIELDS) or any(not isinstance(v, str) or v not in {"current", "scraped"} for v in choices.values()):
            raise ValueError("decision.choices must map output fields to current or scraped")
        if product_id and not any(c["product"]["id"] == product_id for c in row_item["candidates"]):
            raise ValueError("productId must be one of this row's candidates")
        resolved = decision.get("resolved", False)
        if not isinstance(resolved, bool):
            raise ValueError("decision.resolved must be a boolean")
        # Submitting this decision with productId:null is the explicit choice to treat it as new.
        proposed = {"status": decision["status"], "productId": product_id, "resolved": resolved, "choices": choices}
        if decision["status"] == "approved":
            from datascraper.workspace.export import eligibility
            prospective = {**data, "decisions": {**data["decisions"], row_id: proposed}}
            reasons = eligibility(prospective).get(row_id, [])
            if reasons:
                raise ValueError("Row cannot be approved: " + "; ".join(reasons))
        data["decisions"][row_id] = proposed
        data["revision"] += 1
        data["updatedAt"] = _now()
        _atomic_json(directory / "batch.json", data)
    return _detail(data)


class RevisionConflict(ValueError):
    code = "revision_conflict"
