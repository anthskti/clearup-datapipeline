"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { reviewApi } from "@/lib/review";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { BatchDetail, BatchSummary, Candidate, Decision, ReviewField, ReviewRow } from "@/types/review";

const filters = ["all", "new", "existing", "review", "failed", "pending", "approved", "skipped"] as const;
type Filter = typeof filters[number];
const fields: ReviewField[] = ["name", "brand", "category", "labels", "skinType", "country", "capacity", "price", "instructions", "ingredients", "imageUrls", "averageRating", "url", "merchant", "status", "skinTypeSource"];
const lockedFields = new Set<ReviewField>(["name", "brand", "status"]);

function display(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (Array.isArray(value)) return value.length ? value.join(", ") : "—";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}
function currentValue(candidate: Candidate | undefined, field: ReviewField): unknown {
  if (!candidate) return null;
  if (field === "url" || field === "merchant" || field === "price") {
    if (candidate.merchantListings.length > 1) return "Multiple listings — review merchant offers";
    return candidate.merchantListings[0]?.[field === "url" ? "url" : field === "merchant" ? "merchant" : "price"];
  }
  return candidate.product[field as keyof Candidate["product"]];
}
function scrapedValue(row: ReviewRow, field: string): string {
  const target = field.trim().toLowerCase();
  const key = Object.keys(row.scraped).find((header) => header.trim().toLowerCase() === target);
  return key ? row.scraped[key] ?? "" : "";
}
function safeHref(raw: string): string | null {
  try { const url = new URL(raw); return ["http:", "https:"].includes(url.protocol) ? url.toString() : null; } catch { return null; }
}
function formatDate(raw: string | null | undefined) {
  if (!raw) return "Not recorded";
  const date = new Date(raw);
  return Number.isNaN(date.valueOf()) ? "Not recorded" : date.toLocaleString();
}

function ImagePreview({ src }: { src: string | null }) {
  const [failed, setFailed] = useState(false);
  if (!src || failed) return <div aria-hidden="true" className="product-image-fallback">No image</div>;
  // Merchant image hosts vary by batch, so use a plain img instead of Next's fixed host allowlist.
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src} alt="" onError={() => setFailed(true)} className="product-image" />;
}

export default function ReviewPage() {
  const [batches, setBatches] = useState<BatchSummary[]>([]);
  const [batch, setBatch] = useState<BatchDetail | null>(null);
  const [selectedRowId, setSelectedRowId] = useState<string | null>(null);
  const [candidateId, setCandidateId] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [batchName, setBatchName] = useState("");
  const [csvFile, setCsvFile] = useState<File | null>(null);
  const [snapshotFile, setSnapshotFile] = useState<File | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const fileInput = useRef<HTMLInputElement>(null);
  const snapshotInput = useRef<HTMLInputElement>(null);
  const batchRequest = useRef(0);
  const activeBatchId = useRef<string | null>(null);

  const loadBatches = useCallback(async (keepBatchId?: string) => {
    const next = await reviewApi.listBatches();
    setBatches(next);
    return keepBatchId && next.some((item) => item.id === keepBatchId) ? keepBatchId : next[0]?.id;
  }, []);
  const openBatch = useCallback(async (id: string, message = "") => {
    const requestId = ++batchRequest.current;
    setLoading(true); setError("");
    try {
      const [detail] = await Promise.all([reviewApi.getBatch(id), loadBatches(id)]);
      if (requestId !== batchRequest.current) return;
      if (activeBatchId.current !== detail.id) { setFilter("all"); setQuery(""); }
      activeBatchId.current = detail.id;
      setBatch(detail); setSelectedRowId((current) => detail.comparison.rows.some((row) => row.rowId === current) ? current : detail.comparison.rows[0]?.rowId ?? null);
      setCandidateId(null); setNotice(message); setSaveState("idle");
    } catch (reason) { if (requestId === batchRequest.current) setError(reason instanceof Error ? reason.message : "Could not load this batch."); }
    finally { if (requestId === batchRequest.current) setLoading(false); }
  }, [loadBatches]);

  useEffect(() => {
    let active = true;
    reviewApi.listBatches().then((items) => {
      if (!active) return;
      setBatches(items);
      const requestedBatch = new URLSearchParams(window.location.search).get("batch");
      if (requestedBatch) void openBatch(requestedBatch);
      else if (items[0]) void openBatch(items[0].id);
      else setLoading(false);
    }).catch((reason: unknown) => { if (active) { setError(reason instanceof Error ? reason.message : "Could not load batches."); setLoading(false); } });
    return () => { active = false; };
  }, [openBatch]);

  const visibleRows = useMemo(() => {
    if (!batch) return [];
    const needle = query.trim().toLowerCase();
    return batch.comparison.rows.filter((row) => {
      const rowDecision = batch.decisions[row.rowId];
      const failed = scrapedValue(row, "status").toLowerCase() !== "success";
      const matchesFilter = filter === "all" || (filter === "failed" ? failed : filter === "pending" ? rowDecision.status === "pending" : filter === "approved" || filter === "skipped" ? rowDecision.status === filter : row.classification === filter);
      return matchesFilter && (!needle || `${scrapedValue(row, "name")} ${scrapedValue(row, "brand")} ${scrapedValue(row, "merchant")}`.toLowerCase().includes(needle));
    });
  }, [batch, filter, query]);

  const selectedRow = visibleRows.find((row) => row.rowId === selectedRowId) ?? visibleRows[0] ?? null;
  const effectiveSelectedRowId = selectedRow?.rowId ?? null;
  const decision = selectedRow && batch ? batch.decisions[selectedRow.rowId] : null;
  const selectedCandidateId = selectedRowId === effectiveSelectedRowId ? candidateId : null;
  const selectedCandidate = selectedRow?.candidates.find((item) => item.product.id === (decision?.productId ?? selectedCandidateId));

  const patchDecision = async (row: ReviewRow, next: Decision) => {
    if (!batch || busy) return;
    setBusy(true); setSaveState("saving"); setError("");
    try {
      const updated = await reviewApi.saveDecision(batch.id, batch.revision, row.rowId, next);
      setBatch(updated); setBatches((current) => current.map((item) => item.id === updated.id ? updated : item)); setSaveState("saved");
    } catch (reason) {
      const stale = typeof reason === "object" && reason !== null && "status" in reason && reason.status === 409;
      if (stale) await openBatch(batch.id, "This batch changed elsewhere. It has been reloaded; review the current row before continuing.");
      else { setSaveState("error"); setError(reason instanceof Error ? reason.message : "Could not save this decision."); }
    } finally { setBusy(false); }
  };

  const submitBatch = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!csvFile || busy) return;
    const form = new FormData(); form.set("name", batchName.trim() || csvFile.name.replace(/\.csv$/i, "")); form.set("csv", csvFile);
    if (snapshotFile) form.set("snapshot", snapshotFile);
    setBusy(true); setError(""); setNotice("");
    try {
      const created = await reviewApi.createBatch(form);
      activeBatchId.current = created.id;
      setBatch(created); setSelectedRowId(created.comparison.rows[0]?.rowId ?? null); setCandidateId(null); setFilter("all"); setQuery("");
      const next = await reviewApi.listBatches(); setBatches(next); setBatchName(""); setCsvFile(null); setSnapshotFile(null); if (fileInput.current) fileInput.current.value = ""; if (snapshotInput.current) snapshotInput.current.value = "";
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not create the review batch."); }
    finally { setBusy(false); setLoading(false); }
  };

  const exportBatch = async () => {
    if (!batch || busy) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const result = await reviewApi.exportBatch(batch.id, batch.revision);
      const url = URL.createObjectURL(result.blob); const anchor = document.createElement("a"); anchor.href = url; anchor.download = result.filename; anchor.click(); URL.revokeObjectURL(url);
      setNotice(`Exported ${result.filename}. Approval was checked against a fresh catalog snapshot.`);
      try {
        const refreshed = await reviewApi.getBatch(batch.id);
        setBatch(refreshed); setBatches((current) => current.map((item) => item.id === refreshed.id ? refreshed : item));
      } catch { setNotice(`Exported ${result.filename}. The batch was saved, but the refreshed summary could not be loaded.`); }
    } catch (reason) {
      const stale = typeof reason === "object" && reason !== null && "status" in reason && reason.status === 409;
      if (stale) await openBatch(batch.id, "The batch changed before export. It has been reloaded; review it and export again.");
      else setError(reason instanceof Error ? reason.message : "Could not export this batch.");
    } finally { setBusy(false); }
  };

  const updateChoice = (field: ReviewField, choice: "current" | "scraped") => {
    if (!selectedRow || !decision || !selectedCandidate) return;
    const choices = { ...decision.choices, [field]: choice };
    if (field === "skinType" || field === "skinTypeSource") {
      choices.skinType = choice;
      choices.skinTypeSource = choice;
    }
    void patchDecision(selectedRow, { ...decision, status: "pending", productId: selectedCandidate.product.id, resolved: true, choices });
  };
  const chooseCandidate = (id: string | null) => {
    if (!selectedRow || !decision) return;
    setCandidateId(id);
    const choices = id === null
      ? Object.fromEntries(fields.map((field) => [field, "scraped"])) as Decision["choices"]
      : Object.fromEntries(fields.map((field) => [field, ["merchant", "url", "status"].includes(field) ? "scraped" : "current"])) as Decision["choices"];
    void patchDecision(selectedRow, { ...decision, status: "pending", productId: id, resolved: true, choices });
  };

  const selectedImage = selectedCandidate?.product.imageUrls?.[0] ?? (selectedRow ? scrapedValue(selectedRow, "imageUrls").split(/[,|]/)[0]?.trim() : undefined);
  const imageUrl = selectedImage ? safeHref(selectedImage) : null;
  const failedRow = selectedRow ? scrapedValue(selectedRow, "status").toLowerCase() !== "success" : false;
  const eligibilityReasons = selectedRow && batch ? batch.eligibility[selectedRow.rowId] ?? [] : [];
  const targetResolved = Boolean(decision && decision.resolved !== false && (selectedCandidate || selectedRow?.classification === "new" || (selectedRow?.classification === "review" && decision.resolved === true && decision.productId === null)));
  const canApprove = Boolean(selectedRow && !failedRow && targetResolved && eligibilityReasons.length === 0 && !busy && !loading);

  return <div className="app-shell">
    <aside className="sidebar">
      <a href="#review" aria-label="Clearup catalog review" style={{ display: "block", margin: "0 8px 26px", textDecoration: "none", color: "var(--brand)", fontWeight: 800, fontSize: 20 }}>clearup <span style={{ color: "#667987", fontWeight: 500 }}>review</span></a>
      <nav style={{ display: "grid", gap: 8, margin: "0 8px 22px" }}><Link href="/runs">Scrape products</Link><Link href="/">Review products</Link></nav>
      <div className="small-label" style={{ padding: "0 8px 10px" }}>Batch history</div>
      <div className="history-list">
        {batches.map((item) => <button key={item.id} disabled={busy || loading} className="history-item" onClick={() => void openBatch(item.id)} aria-current={batch?.id === item.id ? "page" : undefined} style={{ textAlign: "left", padding: "10px 9px", border: batch?.id === item.id ? "1px solid #c8e3f5" : "1px solid transparent", borderRadius: 7, background: batch?.id === item.id ? "#e8f6ff" : "transparent", color: "inherit" }}>
          <span style={{ display: "block", fontSize: 14, fontWeight: 650, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{item.name}</span>
          <span style={{ display: "block", marginTop: 4, color: "var(--muted)", fontSize: 12 }}>{item.totalCount} rows · {item.approvedCount} approved</span>
        </button>)}
        {!batches.length && <p style={{ padding: "0 8px", color: "var(--muted)", fontSize: 13 }}>Your reviewed batches will appear here.</p>}
      </div>
    </aside>

    <main id="review" className="main">
      <header style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 16, marginBottom: 23 }}>
        <div><div className="small-label">Catalog workspace</div><h1 style={{ margin: "6px 0", fontSize: 26, letterSpacing: "-.02em" }}>Product review</h1><p style={{ margin: 0, color: "var(--muted)", fontSize: 14 }}>Compare scraper rows with the current Clearup catalog before export.</p></div>
        {batch && <Button variant="primary" onClick={() => void exportBatch()} disabled={busy || loading || !batch.approvedCount} aria-label="Export approved rows">Export approved CSV</Button>}
      </header>

      <form onSubmit={submitBatch} className="panel batch-form">
        <label style={{ display: "grid", gap: 6, fontSize: 14, fontWeight: 600 }}>Batch name <Input disabled={busy || loading} value={batchName} onChange={(event) => setBatchName(event.target.value)} placeholder="e.g. YesStyle December" /></label>
        <label style={{ display: "grid", gap: 6, fontSize: 14, fontWeight: 600 }}>Product data file (.csv) <Input ref={fileInput} disabled={busy || loading} type="file" accept=".csv,text/csv" required onChange={(event) => setCsvFile(event.target.files?.[0] ?? null)} /><span style={{ color: "var(--muted)", fontWeight: 400, fontSize: 13 }}>Scraped product rows to compare with Clearup.</span></label>
        <details style={{ fontSize: 14 }}><summary>Use a saved Clearup catalog (advanced)</summary><label style={{ display: "grid", gap: 6, marginTop: 8, fontWeight: 600 }}>Catalog snapshot <Input ref={snapshotInput} disabled={busy || loading} type="file" accept=".json,application/json" onChange={(event) => setSnapshotFile(event.target.files?.[0] ?? null)} /><span style={{ color: "var(--muted)", fontWeight: 400, fontSize: 13 }}>Optional copy for offline comparison. Otherwise the current catalog is fetched live.</span></label></details>
        <Button variant="primary" type="submit" disabled={!csvFile || busy || loading}>{busy ? "Working…" : "Create batch"}</Button>
      </form>

      {(error || notice) && <div role={error ? "alert" : "status"} style={{ padding: "11px 14px", marginBottom: 15, borderRadius: 7, color: error ? "#8f3330" : "#225837", background: error ? "#fff0ee" : "#edf8f1", fontSize: 14 }}>{error || notice}<button onClick={() => { setError(""); setNotice(""); }} aria-label="Dismiss message" style={{ float: "right", border: 0, background: "transparent", color: "inherit" }}>×</button></div>}

      {batch && <><section className="panel" style={{ padding: "13px 16px", marginBottom: 14, display: "flex", flexWrap: "wrap", gap: "8px 24px", alignItems: "center" }} aria-label="Batch summary">
        <strong style={{ fontSize: 15 }}>{batch.name}</strong><span style={{ color: "var(--muted)", fontSize: 13 }}>{batch.totalCount} rows</span>
        {(["new", "existing", "review"] as const).map((kind) => <span key={kind} style={{ color: "var(--muted)", fontSize: 13 }}><b style={{ color: "var(--ink)" }}>{batch.comparison.counts[kind]}</b> {kind}</span>)}
        <span style={{ marginLeft: "auto", color: "var(--muted)", fontSize: 12 }}>Catalog: {batch.catalogSource === "live" ? "Live fetch" : "Snapshot file"} · {formatDate(batch.comparison.snapshotCapturedAt)}</span>
      </section>
      <div className="review-grid">
        <section className="panel" style={{ overflow: "hidden" }} aria-label="Scraped products">
          <div style={{ padding: 13, borderBottom: "1px solid var(--line)" }}><label className="sr-only" htmlFor="product-search">Search products</label><Input id="product-search" disabled={busy || loading} placeholder="Search name, brand, merchant" value={query} onChange={(event) => setQuery(event.target.value)} /></div>
          <div role="tablist" aria-label="Filter products" style={{ display: "flex", flexWrap: "wrap", gap: 5, padding: "0 12px 11px" }}>{filters.map((item) => <button key={item} role="tab" disabled={busy || loading} aria-selected={filter === item} onClick={() => setFilter(item)} style={{ border: 0, borderRadius: 5, padding: "5px 7px", background: filter === item ? "var(--pale-blue)" : "transparent", color: filter === item ? "var(--brand)" : "#596873", fontSize: 13, textTransform: "capitalize" }}>{item}</button>)}</div>
          <div style={{ maxHeight: "65vh", overflowY: "auto" }}>
            {visibleRows.map((row) => { const itemDecision = batch.decisions[row.rowId]; const active = row.rowId === effectiveSelectedRowId; return <button key={row.rowId} disabled={busy || loading} onClick={() => { setSelectedRowId(row.rowId); setCandidateId(null); }} aria-pressed={active} style={{ width: "100%", padding: "12px 14px", textAlign: "left", border: 0, borderTop: "1px solid #edf0f2", background: active ? "#f0f8fd" : "white", color: "inherit" }}>
              <span style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "center" }}><strong style={{ fontSize: 14, lineHeight: 1.35 }}>{scrapedValue(row, "name") || "Unnamed product"}</strong><span style={{ flexShrink: 0, fontSize: 13, color: row.classification === "review" ? "#8c6111" : "var(--muted)" }}>{itemDecision.status}</span></span>
              <span style={{ display: "block", marginTop: 4, color: "var(--muted)", fontSize: 14 }}>{scrapedValue(row, "brand") || "Unknown brand"} · {scrapedValue(row, "merchant") || "Unknown merchant"}</span>
              <span style={{ display: "block", marginTop: 7, color: "#596873", fontSize: 13, textTransform: "capitalize" }}>{row.classification}{row.reason ? ` · ${row.reason}` : ""}</span>
            </button>; })}
            {!visibleRows.length && <p style={{ margin: 0, padding: 22, textAlign: "center", color: "var(--muted)", fontSize: 13 }}>No rows match this filter.</p>}
          </div>
        </section>

        <section className="panel" style={{ minWidth: 0, padding: 18 }} aria-label="Product field comparison">
          {selectedRow && decision ? <>
            <div style={{ display: "flex", gap: 16, alignItems: "flex-start", borderBottom: "1px solid var(--line)", paddingBottom: 16 }}>
              <ImagePreview key={imageUrl ?? "empty"} src={imageUrl} />
              <div style={{ minWidth: 0, flex: 1 }}><div className="small-label">{selectedRow.classification} match</div><h2 style={{ margin: "5px 0 4px", fontSize: 20, lineHeight: 1.3 }}>{scrapedValue(selectedRow, "name") || "Unnamed product"}</h2><div style={{ color: "var(--muted)", fontSize: 14 }}>{scrapedValue(selectedRow, "brand")} · {scrapedValue(selectedRow, "merchant")}</div>{selectedRow.reason && <p style={{ margin: "8px 0 0", fontSize: 14 }}>{selectedRow.reason}</p>}</div>
              <div role="status" style={{ flexShrink: 0, color: saveState === "error" ? "#a43832" : "var(--muted)", fontSize: 12 }}>{saveState === "saving" ? "Saving…" : saveState === "saved" ? "Saved" : saveState === "error" ? "Save failed" : ""}</div>
            </div>

            {selectedRow.candidates.length > 0 && <fieldset style={{ margin: "16px 0", padding: 0, border: 0 }} disabled={busy || loading}><legend style={{ marginBottom: 8, fontSize: 14, fontWeight: 700 }}>Catalog match</legend>
              {selectedRow.classification === "review" && <label style={{ display: "flex", gap: 8, alignItems: "center", padding: "8px 10px", marginBottom: 5, border: "1px solid var(--line)", borderRadius: 7, fontSize: 14 }}><input type="radio" name="candidate" checked={decision.resolved === true && decision.productId === null} onChange={() => chooseCandidate(null)} />Treat as a new product</label>}
              {selectedRow.candidates.map((candidate) => <label key={candidate.product.id} style={{ display: "flex", gap: 8, alignItems: "flex-start", padding: "8px 10px", marginBottom: 5, border: "1px solid var(--line)", borderRadius: 7, fontSize: 14 }}><input type="radio" name="candidate" checked={decision.productId === candidate.product.id} onChange={() => chooseCandidate(candidate.product.id)} /><span><b>{candidate.product.brand}</b> · {candidate.product.name}<small style={{ display: "block", marginTop: 3, color: "var(--muted)", fontSize: 13 }}>{candidate.product.capacity || "Capacity not set"} · {candidate.merchantListings.length} listing(s)</small></span></label>)}
              {selectedRow.classification === "review" && decision.resolved === false && <p style={{ margin: "8px 0 0", color: "#8c6111", fontSize: 12 }}>Choose the matching catalog product or explicitly mark this as new.</p>}
            </fieldset>}

            <div className="field-grid">
              <div className="small-label" style={{ padding: "11px 7px" }}>Field</div><div className="small-label" style={{ padding: "11px 7px" }}>Clearup catalog</div><div className="small-label" style={{ padding: "11px 7px" }}>Scraped row</div>
              {fields.map((field) => {
                const existing = display(currentValue(selectedCandidate, field)); const scraped = display(scrapedValue(selectedRow, field));
                const hasUniqueListing = selectedCandidate?.merchantListings.length === 1;
                const changed = Boolean(selectedCandidate && selectedCandidate.differences[field] !== undefined) || (field === "price" && !hasUniqueListing && Boolean(selectedCandidate));
                const isLocked = lockedFields.has(field) || ((field === "skinType" || field === "skinTypeSource") && selectedCandidate?.product.skinTypeSource === "manual");
                const choice = decision.choices[field] ?? "current";
                return <div key={field} style={{ display: "contents" }}>
                  <div style={{ padding: "10px 7px", borderTop: "1px solid #edf0f2", color: "#475762", fontSize: 14, fontWeight: 650 }}>{field}{(field === "skinType" || field === "skinTypeSource") && selectedCandidate?.product.skinTypeSource === "manual" && <small style={{ display: "block", color: "var(--muted)", fontWeight: 400 }}>manual</small>}</div>
                  <div className="text-wrap" style={{ padding: "10px 7px", borderTop: "1px solid #edf0f2", background: changed && choice === "current" ? "#fff8e7" : "transparent", fontSize: 14, lineHeight: 1.45, color: existing === "—" ? "#9aa4ab" : "inherit" }}>{existing}</div>
                  <div className="text-wrap" style={{ padding: "10px 7px", borderTop: "1px solid #edf0f2", background: changed && choice === "scraped" ? "#fff8e7" : "transparent", fontSize: 14, lineHeight: 1.45, color: scraped === "—" ? "#9aa4ab" : "inherit" }}>
                    {field === "url" && safeHref(scrapedValue(selectedRow, "url")) ? <a href={safeHref(scrapedValue(selectedRow, "url"))!} target="_blank" rel="noreferrer">{scraped}</a> : scraped}
                    {changed && !isLocked && <div role="radiogroup" aria-label={`Choose ${field} value`} style={{ display: "flex", flexWrap: "wrap", gap: 12, marginTop: 6, fontSize: 14 }}><label><input type="radio" name={`choice-${field}`} disabled={busy || loading} checked={choice === "current"} onChange={() => updateChoice(field, "current")} /> Keep current</label><label><input type="radio" name={`choice-${field}`} disabled={busy || loading} checked={choice === "scraped"} onChange={() => updateChoice(field, "scraped")} /> Use scraped</label></div>}
                  </div>
                </div>;
              })}
            </div>

            <div style={{ marginTop: 16, padding: 12, borderRadius: 7, background: eligibilityReasons.length ? "#fff4ed" : "#f4f8fa", color: eligibilityReasons.length ? "#88432b" : "#596873", fontSize: 13 }}>
              {failedRow ? "This row failed to scrape and cannot be approved." : eligibilityReasons.length ? <>Approval needs attention: {eligibilityReasons.join(" · ")}</> : "Ready for approval. Your choices are saved as you make them."}
            </div>
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 14 }}>
              <Button variant="danger" disabled={busy || loading} onClick={() => void patchDecision(selectedRow, { ...decision, status: "skipped" })}>Skip</Button>
              <Button disabled={busy || loading} onClick={() => void patchDecision(selectedRow, { ...decision, status: "pending" })}>Leave pending</Button>
              <Button variant="primary" disabled={!canApprove} onClick={() => void patchDecision(selectedRow, { ...decision, status: "approved", productId: selectedCandidate?.product.id ?? null })}>Approve</Button>
            </div>
          </> : <div style={{ padding: "54px 18px", textAlign: "center" }}><h2 style={{ margin: "0 0 8px", fontSize: 19 }}>{loading ? "Loading batch…" : "Select a product to review"}</h2><p style={{ margin: 0, color: "var(--muted)", fontSize: 14 }}>{loading ? "Loading saved decisions from this batch." : "Choose a row from the list to compare catalog and scraper values."}</p></div>}
        </section>
      </div>
      <p style={{ margin: "12px 2px", color: "var(--muted)", fontSize: 13 }}>Review snapshot captured {formatDate(batch.comparison.snapshotCapturedAt)}. Export rechecks approvals against a fresh catalog snapshot.</p>
      </>}

      {!batch && !loading && <section className="panel" style={{ maxWidth: 700, margin: "34px auto", padding: "38px 24px", textAlign: "center" }}><div style={{ width: 48, height: 48, margin: "0 auto 14px", display: "grid", placeItems: "center", borderRadius: 12, background: "var(--pale-blue)", color: "var(--brand)", fontSize: 24 }}>↗</div><h2 style={{ margin: "0 0 8px", fontSize: 21 }}>Review product data</h2><p style={{ maxWidth: 430, margin: "0 auto", color: "var(--muted)", lineHeight: 1.55, fontSize: 14 }}>Upload product rows from a CSV to compare them with the Clearup catalog. To start a scrape without preparing a file, use <Link href="/runs">Scrape products</Link>. Run data is saved locally in the workspace.</p></section>}
    </main>
  </div>;
}
