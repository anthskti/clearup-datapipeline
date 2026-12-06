"""JSON bridge for the local review UI; no web server or database writes."""

import argparse
import json
import sys
from pathlib import Path

import psycopg

from datascraper.workspace.catalog import create_snapshot, load_snapshot, save_snapshot, write_json
from datascraper.workspace.batches import RevisionConflict, create_batch, decide_batch, get_batch, list_batches
from datascraper.workspace.export import StaleReview, export_batch
from datascraper.workspace.jobs import JobError
from datascraper.workspace.review import compare_snapshot

_ROOT = Path(__file__).resolve().parents[3]


def _path(value: str) -> Path:
    path = Path(value).expanduser()
    return (path if path.is_absolute() else _ROOT / path).resolve()


def main() -> int:
    parser = argparse.ArgumentParser(prog="python -m datascraper.workspace", description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    snapshot = commands.add_parser("snapshot", help="Save a read-only Clearup catalog snapshot")
    snapshot.add_argument("--output", type=_path, required=True)
    compare = commands.add_parser("compare", help="Compare a scraper CSV with a saved snapshot")
    compare.add_argument("--input", type=_path, required=True)
    compare.add_argument("--snapshot", type=_path, required=True)
    compare.add_argument("--output", type=_path, help="Also save the comparison JSON")
    commands.add_parser("batch-list", help="List saved review batches")
    commands.add_parser("batch-create", help="Create a review batch from JSON on stdin")
    get_batch_parser = commands.add_parser("batch-get", help="Read a review batch")
    get_batch_parser.add_argument("--batch-id", required=True)
    decide_parser = commands.add_parser("batch-decide", help="Save one row decision from JSON on stdin")
    decide_parser.add_argument("--batch-id", required=True)
    export_parser = commands.add_parser("batch-export", help="Export approved rows after fresh catalog validation")
    export_parser.add_argument("--batch-id", required=True)
    commands.add_parser("run-list", help="List scrape runs")
    commands.add_parser("run-create", help="Start a detached scrape run from JSON on stdin")
    get_run_parser = commands.add_parser("run-get", help="Read a scrape run")
    get_run_parser.add_argument("--run-id", required=True)
    retry_run_parser = commands.add_parser("run-retry", help="Retry failed or unfinished products")
    retry_run_parser.add_argument("--run-id", required=True)
    review_run_parser = commands.add_parser("run-review", help="Copy scrape results into product review")
    review_run_parser.add_argument("--run-id", required=True)
    worker_parser = commands.add_parser("run-worker", help=argparse.SUPPRESS)
    worker_parser.add_argument("--run-id", required=True)
    args = parser.parse_args()

    try:
        if args.command == "run-worker":
            from datascraper.workspace.jobs import run_worker

            return run_worker(args.run_id)
        if args.command == "run-list":
            from datascraper.workspace.jobs import list_runs

            response = list_runs()
        elif args.command == "run-create":
            from datascraper.workspace.jobs import create_run

            response = create_run(_read_stdin_json())
        elif args.command == "run-get":
            from datascraper.workspace.jobs import get_run

            response = get_run(args.run_id)
        elif args.command == "run-retry":
            from datascraper.workspace.jobs import retry_run

            response = retry_run(args.run_id)
        elif args.command == "run-review":
            from datascraper.workspace.jobs import review_run

            response = review_run(args.run_id, _read_stdin_json())
        elif args.command == "snapshot":
            result = create_snapshot()
            save_snapshot(result, args.output)
            response = {
                "path": str(args.output),
                "capturedAt": result["capturedAt"],
                "productCount": len(result["products"]),
            }
        elif args.command == "compare":
            response = compare_snapshot(args.input, load_snapshot(args.snapshot))
            if args.output:
                write_json(args.output, response)
        elif args.command == "batch-list":
            response = list_batches()
        elif args.command == "batch-get":
            response = get_batch(args.batch_id)
        elif args.command == "batch-create":
            response = create_batch(_read_stdin_json())
        elif args.command == "batch-decide":
            response = decide_batch(args.batch_id, _read_stdin_json())
        else:
            request = _read_stdin_json()
            response = export_batch(args.batch_id, request.get("revision"))
    except RevisionConflict as exc:
        error = {"code": "revision_conflict", "message": str(exc)}
    except JobError as exc:
        error = {"code": exc.code, "message": str(exc)}
    except StaleReview as exc:
        error = {"code": "stale_review", "message": str(exc)}
    except FileNotFoundError as exc:
        if args.command.startswith("batch-"):
            error = {"code": "not_found", "message": "Batch not found"}
        elif args.command.startswith("run-"):
            error = {"code": "not_found", "message": "Run not found"}
        else:
            error = {"code": "invalid_input", "message": str(exc)}
    except psycopg.Error:
        # Driver messages may contain connection details. Keep them out of UI responses.
        error = {
            "code": "database_error",
            "message": "Could not read the Clearup catalog. Check the read-only connection settings.",
        }
    except OSError as exc:
        if args.command.startswith(("batch-", "run-")):
            subject = "scrape run" if args.command.startswith("run-") else "review batch"
            error = {"code": "storage_error", "message": f"Could not read or save the local {subject}."}
        else:
            error = {"code": "invalid_input", "message": str(exc)}
    except (ValueError, json.JSONDecodeError) as exc:
        error = {"code": "invalid_input", "message": str(exc)}
    else:
        sys.stdout.write(json.dumps(response, ensure_ascii=False, allow_nan=False) + "\n")
        return 0

    sys.stderr.write(json.dumps({"error": error}, ensure_ascii=False) + "\n")
    return 1


def _read_stdin_json() -> dict:
    value = json.load(sys.stdin)
    if not isinstance(value, dict):
        raise ValueError("stdin JSON must be an object")
    return value


if __name__ == "__main__":
    raise SystemExit(main())
