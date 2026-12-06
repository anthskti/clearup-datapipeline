"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { runsApi } from "@/lib/runs";
import type { RunDetail, RunInput, RunSummary, Merchant } from "@/types/runs";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

const emptyInput: RunInput = { brand: "", name: "", url: "" };
const active = (status: RunSummary["status"]) => status === "queued" || status === "running";
const date = (value: string | null) => value ? new Date(value).toLocaleString() : "—";

export default function RunsWorkspace() {
  const [merchant, setMerchant] = useState<Merchant>("yesstyle");
  const [mode, setMode] = useState<"names" | "urls">("names");
  const [rows, setRows] = useState<RunInput[]>([{ ...emptyInput }]);
  const [urlText, setUrlText] = useState("");
  const [runName, setRunName] = useState("");
  const [snapshotFile, setSnapshotFile] = useState<File | null>(null);
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [detail, setDetail] = useState<RunDetail | null>(null);
  const [expandedLogs, setExpandedLogs] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [connectionError, setConnectionError] = useState("");
  const detailRequest = useRef(0);
  const listRequest = useRef(0);
  const mounted = useRef(false);
  const selectedId = useRef<string | null>(null);
  const initialSelection = useRef(false);
  const snapshotInput = useRef<HTMLInputElement>(null);
  const router = useRouter();
  const anyActive = runs.some((run) => active(run.status));

  const refresh = useCallback(async (requestedId?: string) => {
    const requestId = ++listRequest.current;
    const next = await runsApi.list();
    if (requestId !== listRequest.current || !mounted.current) return;
    setRuns(next); setConnectionError("");
    if (requestedId && selectedId.current !== requestedId) selectedId.current = requestedId;
    if (!initialSelection.current && !selectedId.current && next.length) {
      initialSelection.current = true;
      selectedId.current = (next.find((run) => active(run.status)) ?? next[0]).id;
    }
    const id = selectedId.current;
    if (id && next.some((run) => run.id === id)) {
      const current = detailRequest.current;
      const value = await runsApi.get(id);
      if (current === detailRequest.current && mounted.current && selectedId.current === id) setDetail(value);
    }
  }, []);

  useEffect(() => {
    let stopped = false;
    mounted.current = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try { await refresh(); } catch (reason) { if (!stopped) setConnectionError(reason instanceof Error ? reason.message : "Could not refresh run history."); }
      if (!stopped) timer = setTimeout(poll, 2000);
    };
    void poll();
    return () => { stopped = true; mounted.current = false; clearTimeout(timer); };
  }, [refresh]);

  const selectRun = async (id: string) => {
    selectedId.current = id;
    const requestId = ++detailRequest.current;
    setError("");
    try { const value = await runsApi.get(id); if (requestId === detailRequest.current && selectedId.current === id && mounted.current) { setDetail(value); setExpandedLogs(false); } }
    catch (reason) { if (requestId === detailRequest.current && mounted.current) setError(reason instanceof Error ? reason.message : "Could not load run."); }
  };
  const changeRow = (index: number, field: keyof RunInput, value: string) => setRows((current) => current.map((row, i) => i === index ? { ...row, [field]: value } : row));
  const parsedRows: RunInput[] = mode === "urls"
    ? urlText.split(/\r?\n/).map((url) => ({ url: url.trim() })).filter((row) => row.url)
    : rows.map(({ brand, name }) => ({ brand: brand?.trim(), name: name?.trim() })).filter((row) => row.brand || row.name);
  const validRows = parsedRows.filter((row) => {
    if (mode === "urls" || merchant === "sephora") { try { const url = new URL(row.url ?? ""); const host = url.hostname.toLowerCase(); const allowedHost = merchant === "sephora" ? (host === "sephora.com" || host.endsWith(".sephora.com")) : (host === "yesstyle.com" || host.endsWith(".yesstyle.com")); const allowedPath = merchant === "sephora" ? /^\/ca\/en\/product\/.+-p\d+\/?$/i.test(url.pathname) : /^\/en\/(?:.*\/)?info\.html\/pid\./i.test(url.pathname); return url.protocol === "https:" && allowedHost && allowedPath; } catch { return false; } }
    return Boolean(row.brand && row.name);
  });
  const invalidCount = parsedRows.length - validRows.length;
  const tooManyRows = parsedRows.length > 500;

  const createRun = async (event: React.FormEvent) => {
    event.preventDefault(); if (busy || anyActive || !validRows.length || invalidCount > 0 || tooManyRows || runName.trim().length > 200) return;
    setBusy(true); setError(""); setMessage("");
    try { const created = await runsApi.create({ merchant, name: runName.trim() || undefined, products: validRows }); selectedId.current = created.id; setDetail(created); await refresh(created.id); setMessage("Run queued. It continues in the background if you leave this page."); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Could not start scrape."); }
    finally { setBusy(false); }
  };
  const retry = async () => {
    if (!detail || busy || anyActive) return;
    setBusy(true); setError(""); setMessage("");
    try { const next = await runsApi.retry(detail.id); selectedId.current = next.id; setDetail(next); await refresh(next.id); setMessage("Retry queued."); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Could not retry run."); }
    finally { setBusy(false); }
  };
  const review = async () => {
    if (!detail || busy) return;
    setBusy(true); setError("");
    try { const batch = await runsApi.review(detail.id, snapshotFile ?? undefined); router.push(`/?batch=${encodeURIComponent(batch.id)}`); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Could not prepare review batch."); setBusy(false); }
  };

  return <div className="app-shell">
    <aside className="sidebar"><Link href="/" style={{ display: "block", margin: "0 8px 26px", textDecoration: "none", color: "var(--brand)", fontWeight: 800, fontSize: 20 }}>clearup <span style={{ color: "#667987", fontWeight: 500 }}>workspace</span></Link>
      <nav style={{ display: "grid", gap: 8, margin: "0 8px 22px" }}><Link href="/runs">Scrape products</Link><Link href="/">Review products</Link></nav>
      <div className="small-label" style={{ padding: "0 8px 10px" }}>Scrape runs</div>
      <div className="history-list">{runs.map((run) => <button key={run.id} disabled={busy} className="history-item" onClick={() => void selectRun(run.id)} aria-current={detail?.id === run.id ? "page" : undefined} style={{ textAlign: "left", padding: "10px 9px", border: detail?.id === run.id ? "1px solid #c8e3f5" : "1px solid transparent", borderRadius: 7, background: detail?.id === run.id ? "#e8f6ff" : "transparent", color: "inherit" }}><b>{run.name}</b><span style={{ display: "block", marginTop: 4, color: "var(--muted)", fontSize: 12 }}>{run.merchant} · {run.status} · {run.successCount}/{run.totalCount}</span></button>)}{!runs.length && <p style={{ padding: "0 8px", color: "var(--muted)", fontSize: 13 }}>Your scrape runs will appear here.</p>}</div>
    </aside>
    <main className="main">
      <header style={{ marginBottom: 23 }}><div className="small-label">Product data</div><h1 style={{ margin: "6px 0", fontSize: 26 }}>Scrape products</h1><p style={{ margin: 0, color: "var(--muted)", fontSize: 14 }}>Enter products here; no CSV preparation needed. Runs are saved locally and continue in the background.</p></header>
      {(error || connectionError || message) && <div role={error || connectionError ? "alert" : "status"} style={{ padding: 11, marginBottom: 15, borderRadius: 7, color: error || connectionError ? "#8f3330" : "#225837", background: error || connectionError ? "#fff0ee" : "#edf8f1", fontSize: 14 }}>{error || connectionError || message}{connectionError && <span> · Retrying automatically.</span>}</div>}
      <form onSubmit={createRun} className="panel" style={{ padding: 16, marginBottom: 18 }}>
        <label style={{ display: "grid", gap: 6, maxWidth: 480, marginBottom: 14, fontWeight: 600, fontSize: 14 }}>Run name (optional)<Input value={runName} maxLength={200} disabled={busy || anyActive} onChange={(event) => setRunName(event.target.value)} placeholder="Generated from merchant and date if blank" /><span style={{ color: "var(--muted)", fontWeight: 400 }}>Up to 200 characters.</span></label>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(190px,1fr))", gap: 14, marginBottom: 16 }}>
          <label style={{ display: "grid", gap: 6, fontWeight: 600, fontSize: 14 }}>Merchant<select className="input" value={merchant} disabled={busy || anyActive} onChange={(event) => { const next = event.target.value as Merchant; setMerchant(next); if (next === "sephora") setMode("urls"); }}><option value="yesstyle">YesStyle</option><option value="sephora">Sephora</option></select></label>
          <label style={{ display: "grid", gap: 6, fontWeight: 600, fontSize: 14 }}>Entry format<select className="input" value={mode} disabled={busy || anyActive || merchant === "sephora"} onChange={(event) => setMode(event.target.value as "names" | "urls")}><option value="names">Brand and product names</option><option value="urls">Paste product URLs</option></select></label>
        </div>
        {mode === "urls" ? <label style={{ display: "grid", gap: 6, fontWeight: 600, fontSize: 14 }}>Product URLs <textarea className="input" rows={6} value={urlText} disabled={busy || anyActive} onChange={(event) => setUrlText(event.target.value)} placeholder="Paste one product URL per line" /><span style={{ color: "var(--muted)", fontWeight: 400 }}>One YesStyle or Sephora product page URL per line.</span></label>
          : <><p style={{ margin: "0 0 9px", fontSize: 14, color: "var(--muted)" }}>Enter a brand and product name for each item. YesStyle search picks a result that still needs review on the merchant page.</p><div style={{ display: "grid", gap: 8 }}>{rows.map((row, index) => <div key={index} style={{ display: "grid", gridTemplateColumns: "minmax(120px,1fr) minmax(160px,2fr) auto", gap: 8 }}><Input aria-label={`Brand row ${index + 1}`} value={row.brand} disabled={busy || anyActive} onChange={(event) => changeRow(index, "brand", event.target.value)} placeholder="Brand" /><Input aria-label={`Product name row ${index + 1}`} value={row.name} disabled={busy || anyActive} onChange={(event) => changeRow(index, "name", event.target.value)} placeholder="Product name" /><Button type="button" disabled={busy || anyActive || rows.length === 1} onClick={() => setRows((current) => current.filter((_, i) => i !== index))}>Remove</Button></div>)}</div><Button type="button" disabled={busy || anyActive} style={{ marginTop: 10 }} onClick={() => setRows((current) => [...current, { ...emptyInput }])}>Add product</Button></>}
        {parsedRows.length > 0 && <p style={{ margin: "12px 0 0", color: invalidCount || tooManyRows ? "#8f3330" : "var(--muted)", fontSize: 13 }}>{validRows.length} valid row(s){invalidCount ? ` · ${invalidCount} incomplete or invalid row(s) need correction before starting` : ""}{tooManyRows ? " · Maximum 500 rows per run." : ""}</p>}
        {anyActive && <p role="status" style={{ color: "#8c6111", fontSize: 13 }}>A scrape run is already active. Wait for it to finish before starting another.</p>}
        <Button variant="primary" type="submit" disabled={busy || anyActive || validRows.length === 0 || invalidCount > 0 || tooManyRows || runName.trim().length > 200} style={{ marginTop: 14 }}>{busy ? "Working…" : "Start scrape"}</Button>
      </form>
      {detail && <section className="panel" style={{ padding: 16 }} aria-label="Selected scrape run">
        <header style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 10 }}><div><div className="small-label">{detail.merchant} · {date(detail.createdAt)}</div><h2 style={{ margin: "5px 0", fontSize: 20 }}>{detail.name}</h2></div><strong>{detail.status}</strong></header>
        {detail.parentRunId && <p style={{ fontSize: 13, color: "var(--muted)" }}>Retry of run {detail.parentRunId}</p>}
        {detail.error && <p role="alert" style={{ color: "#8f3330" }}>{detail.error}</p>}
        <p style={{ display: "flex", flexWrap: "wrap", gap: "6px 16px", fontSize: 14 }}><span>Completed {detail.completedCount}/{detail.totalCount}</span><span>Success {detail.successCount}</span><span>Failed {detail.failedCount}</span><span>Remaining {detail.remainingCount}</span><span>Started {date(detail.startedAt)}</span><span>Finished {date(detail.finishedAt)}</span></p>
        {detail.products?.length > 0 && <div style={{ overflowX: "auto" }}><table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}><thead><tr><th align="left">Brand</th><th align="left">Product</th><th align="left">URL</th></tr></thead><tbody>{detail.products.map((product, index) => <tr key={`${product.url}-${index}`}><td style={{ padding: 7, borderTop: "1px solid var(--line)" }}>{product.brand}</td><td style={{ padding: 7, borderTop: "1px solid var(--line)" }}>{product.name}</td><td style={{ padding: 7, borderTop: "1px solid var(--line)", overflowWrap: "anywhere" }}>{product.url}</td></tr>)}</tbody></table></div>}
        {!active(detail.status) && detail.successCount > 0 && <div style={{ marginTop: 12 }}><Button variant="primary" disabled={busy} onClick={() => void review()}>Review results</Button><details style={{ marginTop: 10, fontSize: 14 }}><summary>Use a saved Clearup catalog (advanced)</summary><label style={{ display: "grid", gap: 6, maxWidth: 500, marginTop: 8, fontWeight: 600 }}>Catalog snapshot <Input ref={snapshotInput} type="file" accept=".json,application/json" disabled={busy} onChange={(event) => setSnapshotFile(event.target.files?.[0] ?? null)} /><span style={{ color: "var(--muted)", fontWeight: 400 }}>Optional snapshot copy for offline comparison. Otherwise the current catalog is fetched live.</span></label></details></div>}
        {!active(detail.status) && detail.successCount === 0 && <p role="alert" style={{ color: "#8f3330", fontSize: 14 }}>No successful products to review. Check the run logs and input rows.</p>}
        {!active(detail.status) && detail.remainingCount + detail.failedCount > 0 && <Button disabled={busy || anyActive} onClick={() => void retry()} style={{ marginTop: 12 }}>Retry failed or unfinished</Button>}
        <details open={expandedLogs} onToggle={(event) => setExpandedLogs(event.currentTarget.open)} style={{ marginTop: 14 }}><summary>Run logs{detail.logTruncated ? " (tail; earlier lines omitted)" : ""}</summary><pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: 420, overflow: "auto", padding: 10, background: "#f5f7f9", fontSize: 12 }}>{detail.logTail || "No log output yet."}</pre></details>
      </section>}
    </main>
  </div>;
}
