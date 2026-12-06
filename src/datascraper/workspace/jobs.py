"""Persistent local scrape jobs and their immutable review handoff."""

from __future__ import annotations

import csv
import fcntl
import io
import json
import os
import re
import subprocess
import sys
import tempfile
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator
from urllib.parse import urlsplit

from datascraper.models import OUTPUT_FIELDS
from datascraper.taxonomy import normalize_product_identity_text
from datascraper.workspace.batches import create_batch

_ROOT = Path(__file__).resolve().parents[3]
_RUN_ROOT = _ROOT / "outputs" / "workspace" / "runs"
_UUID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$")
_ACTIVE_LOCK = _RUN_ROOT / ".active.lock"
_MAX_PRODUCTS = 500
_MAX_FIELD = 500
_LOG_TAIL_BYTES = 12_000
_STATUSES = {"queued", "running", "completed", "partial", "failed", "interrupted"}


class JobError(ValueError):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def _now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _run_dir(run_id: str) -> Path:
    if not isinstance(run_id, str) or not _UUID.fullmatch(run_id):
        raise ValueError("Invalid run id")
    if any(p.is_symlink() for p in (_ROOT / "outputs", _ROOT / "outputs" / "workspace", _RUN_ROOT)):
        raise ValueError("Invalid run storage path")
    path = _RUN_ROOT / run_id
    if path.is_symlink() or path.resolve().parent != _RUN_ROOT.resolve():
        raise ValueError("Invalid run path")
    return path


def _atomic_json(path: Path, value: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, name = tempfile.mkstemp(prefix=f".{path.name}.", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(value, handle, ensure_ascii=False, indent=2, allow_nan=False)
            handle.write("\n")
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(name, path)
    finally:
        Path(name).unlink(missing_ok=True)


@contextmanager
def _locked(path: Path, *, blocking: bool = True) -> Iterator[Any]:
    path.parent.mkdir(parents=True, exist_ok=True)
    handle = path.open("a+b")
    try:
        flags = fcntl.LOCK_EX | (0 if blocking else fcntl.LOCK_NB)
        fcntl.flock(handle.fileno(), flags)
        yield handle
    finally:
        handle.close()


def _load(run_id: str) -> dict[str, Any]:
    path = _run_dir(run_id) / "run.json"
    if path.is_symlink() or not path.is_file():
        raise FileNotFoundError("Run not found")
    with path.open(encoding="utf-8") as handle:
        data = json.load(handle)
    return data


def _save(run_id: str, data: dict[str, Any]) -> None:
    _atomic_json(_run_dir(run_id) / "run.json", data)


def _validate_url(merchant: str, value: str) -> str:
    parts = urlsplit(value)
    host = (parts.hostname or "").casefold()
    if parts.scheme.casefold() not in {"http", "https"} or parts.username or parts.password:
        raise ValueError("Product URLs must be public HTTP(S) URLs")
    if merchant == "yesstyle":
        valid = (host == "yesstyle.com" or host.endswith(".yesstyle.com")) and parts.path.casefold().startswith("/en/") and "/info.html/pid." in parts.path.casefold()
    else:
        valid = (host == "sephora.com" or host.endswith(".sephora.com")) and parts.path.casefold().startswith("/ca/en/product/") and bool(re.search(r"-p\d+/?$", parts.path, re.I))
    if not valid:
        raise ValueError(f"URL is not a supported Canadian {merchant.title()} product URL")
    return value


def _products(payload: dict[str, Any], merchant: str) -> list[dict[str, str]]:
    if set(payload) - {"merchant", "name", "products"}:
        raise ValueError("Unexpected run fields")
    rows = payload.get("products")
    if not isinstance(rows, list) or not rows or len(rows) > _MAX_PRODUCTS:
        raise ValueError(f"products must contain 1 to {_MAX_PRODUCTS} rows")
    result: list[dict[str, str]] = []
    seen: set[tuple[str, ...]] = set()
    for row in rows:
        if not isinstance(row, dict):
            raise ValueError("Each product must be an object")
        if set(row) - {"brand", "name", "url"}:
            raise ValueError("Product rows accept brand, name, and url only")
        clean: dict[str, str] = {}
        for key in ("brand", "name", "url"):
            value = row.get(key, "")
            if value is None:
                value = ""
            if not isinstance(value, str) or len(value) > _MAX_FIELD:
                raise ValueError(f"{key} must be a string of at most {_MAX_FIELD} characters")
            clean[key] = value.strip()
        if clean["url"]:
            clean["url"] = _validate_url(merchant, clean["url"])
        else:
            if merchant != "yesstyle" or not clean["brand"] or not clean["name"]:
                raise ValueError("Name based input requires YesStyle brand and name")
        if clean["name"] and not clean["brand"] and not clean["url"]:
            raise ValueError("A product name requires a brand")
        if clean["url"]:
            key = ("url", _url_key(clean["url"]))
        else:
            key = ("name", normalize_product_identity_text(clean["brand"]), normalize_product_identity_text(clean["name"]))
        if key not in seen:
            result.append(clean)
            seen.add(key)
    if not result:
        raise ValueError("No distinct products to scrape")
    return result


def _write_input(directory: Path, merchant: str, products: list[dict[str, str]]) -> None:
    path = directory / "input.csv"
    with path.open("w", newline="", encoding="utf-8") as handle:
        if merchant == "yesstyle":
            writer = csv.DictWriter(handle, fieldnames=["Brand", "Name", "url"])
            writer.writeheader()
            for p in products:
                writer.writerow({"Brand": p["brand"], "Name": p["name"], "url": p["url"]})
        else:
            writer = csv.DictWriter(handle, fieldnames=["product_id", "url"])
            writer.writeheader()
            for p in products:
                product_id = re.search(r"-P(\d+)(?:/?$)", urlsplit(p["url"]).path, re.I).group(1)  # validated above
                writer.writerow({"product_id": f"P{product_id}", "url": p["url"]})
    path.chmod(0o444)


def _start_run(merchant: str, products: list[dict[str, str]], name: str | None, parent_id: str | None = None) -> dict[str, Any]:
    _RUN_ROOT.mkdir(parents=True, exist_ok=True)
    try:
        active_context = _locked(_ACTIVE_LOCK, blocking=False)
        active = active_context.__enter__()
    except BlockingIOError as exc:
        raise JobError("run_active", "Another scrape run is already active") from exc
    try:
        run_id = str(uuid.uuid4())
        directory = _run_dir(run_id)
        directory.mkdir(parents=False, exist_ok=False)
        _write_input(directory, merchant, products)
        now = _now()
        data = {
            "id": run_id,
            "name": (name.strip() if isinstance(name, str) and name.strip() else f"{merchant.title()} {datetime.now().strftime('%Y-%m-%d %H:%M')}")[:200],
            "merchant": merchant, "status": "queued", "createdAt": now, "startedAt": None,
            "finishedAt": None, "totalCount": len(products), "completedCount": 0,
            "successCount": 0, "failedCount": 0, "remainingCount": len(products),
            "parentRunId": parent_id, "reviewBatchId": None, "error": None,
            "products": products, "pid": None, "exitCode": None,
        }
        with _locked(directory / ".lifetime.lock") as lifetime:
            command = [sys.executable, "-m", "datascraper.workspace", "run-worker", "--run-id", run_id]
            environment = {**os.environ, "DATASCRAPER_ACTIVE_FD": str(active.fileno()),
                           "DATASCRAPER_LIFETIME_FD": str(lifetime.fileno())}
            with _locked(directory / ".meta.lock"):
                _save(run_id, data)
                try:
                    child = subprocess.Popen(command, cwd=_ROOT, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                             stderr=subprocess.DEVNULL, start_new_session=True,
                                             pass_fds=(active.fileno(), lifetime.fileno()), env=environment)
                except OSError:
                    data["status"] = "failed"
                    data["finishedAt"] = _now()
                    data["error"] = "Could not start the local scrape worker"
                    with (directory / "run.log").open("ab") as log:
                        log.write(b"Could not start the local scrape worker\n")
                    _save(run_id, data)
                else:
                    data["pid"] = child.pid
                    _save(run_id, data)
    finally:
        active_context.__exit__(None, None, None)
    return _detail(run_id)


def create_run(payload: dict[str, Any]) -> dict[str, Any]:
    merchant = payload.get("merchant")
    if not isinstance(merchant, str) or merchant not in {"yesstyle", "sephora"}:
        raise ValueError("merchant must be yesstyle or sephora")
    name = payload.get("name")
    if name is not None and (not isinstance(name, str) or len(name) > 200):
        raise ValueError("name must be a string of at most 200 characters")
    return _start_run(merchant, _products(payload, merchant), name)


def _read_rows(run_id: str) -> tuple[list[dict[str, str]], bool]:
    path = _run_dir(run_id) / "products.csv"
    if not path.exists():
        return [], False
    parse_failed = False
    try:
        raw = path.read_bytes()
    except OSError:
        return [], False
    complete = raw.endswith(b"\n")
    try:
        reader = csv.reader(io.StringIO(raw.decode("utf-8-sig"), newline=""), strict=True)
        header = next(reader, None)
        if not header:
            return [], complete
        parsed = []
        while True:
            try:
                record = next(reader)
            except StopIteration:
                break
            except csv.Error:
                parse_failed = True
                break
            if len(record) != len(header):
                parse_failed = True
                break
            parsed.append(dict(zip(header, record)))
        if not complete and parsed and not parse_failed:
            parsed.pop()
        rows = parsed
    except (UnicodeDecodeError, csv.Error, StopIteration):
        return [], False
    return rows, complete


def _outcomes(data: dict[str, Any], rows: list[dict[str, str]]) -> dict[int, str]:
    inputs = data["products"]
    outcomes: dict[int, str] = {}
    for row in rows:
        url = (row.get("url") or "").strip()
        brand = normalize_product_identity_text((row.get("brand") or "").strip())
        name = normalize_product_identity_text((row.get("name") or "").strip())
        candidates = [i for i, p in enumerate(inputs) if url and p["url"] and _url_key(p["url"]) == _url_key(url)]
        if not candidates and (brand or name):
            candidates = [i for i, p in enumerate(inputs) if not p["url"] and normalize_product_identity_text(p["brand"]) == brand and normalize_product_identity_text(p["name"]) == name]
        if candidates:
            outcome = "success" if (row.get("status") or "").casefold() == "success" else "failed"
            for idx in candidates:
                if outcomes.get(idx) != "success":
                    outcomes[idx] = outcome
    return outcomes


def _reconcile(run_id: str) -> dict[str, Any]:
    directory = _run_dir(run_id)
    _load(run_id)
    with _locked(directory / ".meta.lock"):
        data = _load(run_id)
        if data["status"] in {"queued", "running"}:
            try:
                with _locked(directory / ".lifetime.lock", blocking=False):
                    alive = False
            except BlockingIOError:
                alive = True
            if not alive:
                data["status"] = "interrupted"
                data["finishedAt"] = _now()
                data["error"] = "Worker stopped before the run finished"
        rows, _ = _read_rows(run_id)
        outcomes = _outcomes(data, rows)
        data["completedCount"] = len(outcomes)
        data["successCount"] = sum(v == "success" for v in outcomes.values())
        data["failedCount"] = sum(v == "failed" for v in outcomes.values())
        data["remainingCount"] = data["totalCount"] - len(outcomes)
        if data["status"] == "queued" and data.get("pid"):
            data["status"] = "running"
            data["startedAt"] = data["startedAt"] or data["createdAt"]
        if data["status"] == "running" and not _is_worker_alive(directory):
            data["status"] = "interrupted"
            data["finishedAt"] = data["finishedAt"] or _now()
            data["error"] = "Worker stopped before it recorded a final result"
        _save(run_id, data)
        return data


def _is_worker_alive(directory: Path) -> bool:
    try:
        with _locked(directory / ".lifetime.lock", blocking=False):
            return False
    except BlockingIOError:
        return True


def _tail(run_id: str) -> tuple[str, bool]:
    path = _run_dir(run_id) / "run.log"
    try:
        size = path.stat().st_size
        with path.open("rb") as handle:
            handle.seek(max(0, size - _LOG_TAIL_BYTES))
            raw = handle.read(_LOG_TAIL_BYTES)
    except OSError:
        return "", False
    truncated = size > _LOG_TAIL_BYTES
    text = raw.decode("utf-8", "replace")
    return text, truncated


def _summary(data: dict[str, Any]) -> dict[str, Any]:
    return {key: data.get(key) for key in ("id", "name", "merchant", "status", "createdAt", "startedAt", "finishedAt", "totalCount", "completedCount", "successCount", "failedCount", "remainingCount", "parentRunId", "reviewBatchId", "error")}


def _detail(run_id: str) -> dict[str, Any]:
    data = _reconcile(run_id)
    log_tail, truncated = _tail(run_id)
    return {**_summary(data), "products": data["products"], "logTail": log_tail, "logTruncated": truncated}


def list_runs() -> dict[str, Any]:
    _RUN_ROOT.mkdir(parents=True, exist_ok=True)
    runs = []
    for path in _RUN_ROOT.iterdir():
        if path.is_dir() and not path.is_symlink() and _UUID.fullmatch(path.name):
            try:
                runs.append(_summary(_reconcile(path.name)))
            except (OSError, ValueError, KeyError, json.JSONDecodeError):
                continue
    runs.sort(key=lambda r: r["createdAt"], reverse=True)
    return {"runs": runs}


def get_run(run_id: str) -> dict[str, Any]:
    return _detail(run_id)


def retry_run(run_id: str) -> dict[str, Any]:
    data = _reconcile(run_id)
    if data["status"] in {"queued", "running"}:
        raise JobError("run_active", "Wait for this run to finish before retrying")
    rows, _ = _read_rows(run_id)
    outcomes = _outcomes(data, rows)
    retry_products = [p for i, p in enumerate(data["products"]) if outcomes.get(i) != "success"]
    if not retry_products:
        raise ValueError("Run has no failed or unfinished products to retry")
    return _start_run(data["merchant"], retry_products, f"{data['name']} retry", run_id)


def review_run(run_id: str, payload: dict[str, Any]) -> dict[str, Any]:
    directory = _run_dir(run_id)
    data = _reconcile(run_id)
    if data["status"] in {"queued", "running"}:
        raise JobError("run_not_finished", "Run must finish before review")
    with _locked(directory / ".meta.lock"):
        data = _load(run_id)
        if data["status"] in {"queued", "running"}:
            raise JobError("run_not_finished", "Run must finish before review")
        if data.get("reviewBatchId"):
            from datascraper.workspace.batches import get_batch
            return get_batch(data["reviewBatchId"])
        rows, _ = _read_rows(run_id)
        outcomes = _outcomes(data, rows)
        if not any(value == "success" for value in outcomes.values()):
            raise ValueError("Run has no successful products to review")
        output = io.StringIO(newline="")
        writer = csv.DictWriter(output, fieldnames=OUTPUT_FIELDS, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(rows)
        batch_payload = {"name": data["name"], "csv": output.getvalue()}
        snapshot = payload.get("snapshot")
        if snapshot is not None:
            batch_payload["snapshot"] = snapshot
        batch = create_batch(batch_payload)
        data["reviewBatchId"] = batch["id"]
        _save(run_id, data)
        return batch


def run_worker(run_id: str) -> int:
    active_fd, lifetime_fd = _inherited_descriptors()
    directory = _run_dir(run_id)
    with _locked(directory / ".meta.lock"):
        data = _load(run_id)
        data["status"] = "running"
        data["startedAt"] = _now()
        _save(run_id, data)
    entrypoint = (
        "import logging; logging.getLogger().handlers=[logging.NullHandler()]; "
        "from datascraper.cli import main; main()"
        if data["merchant"] == "yesstyle"
        else "from datascraper.cli import main; main()"
    )
    command = [sys.executable, "-c", entrypoint, "scrape", data["merchant"],
               "--input", str(directory / "input.csv"), "--output", str(directory / "products.csv")]
    with (directory / "run.log").open("ab") as log:
        try:
            result = subprocess.run(command, cwd=_ROOT, stdin=subprocess.DEVNULL, stdout=log,
                                    stderr=subprocess.STDOUT, pass_fds=(active_fd, lifetime_fd))
            exit_code = result.returncode
        except Exception:
            log.write(b"Internal scrape worker failed\n")
            exit_code = 1
    with _locked(directory / ".meta.lock"):
        os.close(active_fd)
        os.close(lifetime_fd)
        data = _load(run_id)
        data["exitCode"] = exit_code
        rows, _ = _read_rows(run_id)
        outcomes = _outcomes(data, rows)
        success_count = sum(v == "success" for v in outcomes.values())
        if exit_code != 0:
            data["status"] = "failed"
        elif success_count == data["totalCount"]:
            data["status"] = "completed"
        elif success_count:
            data["status"] = "partial"
        else:
            data["status"] = "failed"
        data["finishedAt"] = _now()
        if exit_code != 0:
            data["error"] = f"Scraper exited with code {exit_code}; successful product rows were retained"
        elif data["status"] != "completed":
            data["error"] = "Some products did not produce successful output"
        _save(run_id, data)
    return exit_code


def _inherited_descriptors() -> tuple[int, int]:
    try:
        active_fd = int(os.environ["DATASCRAPER_ACTIVE_FD"])
        lifetime_fd = int(os.environ["DATASCRAPER_LIFETIME_FD"])
        if active_fd == lifetime_fd:
            raise ValueError
        os.fstat(active_fd)
        os.fstat(lifetime_fd)
        return active_fd, lifetime_fd
    except (KeyError, ValueError, OSError) as exc:
        raise RuntimeError("Internal scrape worker is missing its inherited locks") from exc


def _url_key(url: str) -> str:
    parts = urlsplit(url)
    try:
        port = f":{parts.port}" if parts.port else ""
    except ValueError:
        return url.strip()
    return f"{parts.scheme.casefold()}://{(parts.hostname or '').casefold()}{port}{parts.path}?{parts.query}#{parts.fragment}"
