# Clearup catalog review

Local Next.js interface for the Python datascraper. See the [root README](../README.md#local-product-review-ui)
for setup, environment settings, and the review workflow.

Run from this directory:

```bash
bun install
bun dev
```

The app runs at `http://127.0.0.1:3001`. It invokes the existing Python workspace
bridge through `uv`; there is no separate Python HTTP server.
The bridge automatically loads the repo-root `.env` for Python commands. Keep the
credentials there; you do not need a separate `frontend/.env` or a shell `source` step.

- `src/app/`: route pages, layout, and thin API handlers.
- `src/components/review/`: interactive batch and comparison UI.
- `src/components/runs/`: product entry, saved scrape attempts, progress, and retries.
- `src/components/ui/`: reusable controls.
- `src/lib/review.ts` and `src/lib/runs.ts`: browser API calls.
- `src/lib/server/`: server-only process bridge and request validation.
- `src/types/`: shared review data types.

`bun run test`, `bun run lint`, and `bun run build` run the frontend checks.
Do not deploy this app: it assumes local files, a local Python installation, and
read-only Clearup access. Open `/runs` to start a scrape, then use **Review results**
to copy its product data into a saved review batch. Enrichment and image preparation
continue to use the existing Python commands.
