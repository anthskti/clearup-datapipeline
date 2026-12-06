import { badInput, checkLocalRequest, jsonError, readLimitedBody, runWorkspace } from "@/lib/server/workspace";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const blocked = checkLocalRequest(request);
  if (blocked) return blocked;
  try {
    const result = await runWorkspace<{ batches: unknown[] }>(["batch-list"], undefined, 10_000);
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return jsonError(error); }
}

export async function POST(request: Request) {
  const blocked = checkLocalRequest(request, true);
  if (blocked) return blocked;
  const contentLength = request.headers.get("content-length");
  if (contentLength && (!/^\d+$/.test(contentLength) || Number(contentLength) > 31 * 1024 * 1024)) return jsonError(badInput("Multipart request exceeds the 31 MB limit"));
  try {
    if (!request.headers.get("content-type")?.toLowerCase().startsWith("multipart/form-data;")) throw badInput("Expected multipart/form-data");
    const bytes = await readLimitedBody(request, 31 * 1024 * 1024);
    const formRequest = new Request(request.url, { method: "POST", headers: request.headers, body: new Blob([bytes as BlobPart]) });
    let form: FormData;
    try { form = await formRequest.formData(); }
    catch { throw badInput("Malformed multipart/form-data request"); }
    const name = form.get("name");
    const csv = form.get("csv");
    const snapshot = form.get("snapshot");
    if (typeof name !== "string" || !name.trim()) throw badInput("Batch name is required");
    if (!(csv instanceof File)) throw badInput("CSV file is required");
    if (csv.size > 10 * 1024 * 1024) throw badInput("CSV file exceeds the 10 MB limit");
    let csvText: string;
    try { csvText = new TextDecoder("utf-8", { fatal: true }).decode(await csv.arrayBuffer()); }
    catch { throw badInput("CSV must be valid UTF-8"); }
    let snapshotData: unknown;
    if (snapshot !== null) {
      if (!(snapshot instanceof File)) throw badInput("Snapshot must be a JSON file");
      if (snapshot.size > 20 * 1024 * 1024) throw badInput("Snapshot file exceeds the 20 MB limit");
      try { snapshotData = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await snapshot.arrayBuffer())); }
      catch { throw badInput("Snapshot must be valid UTF-8 JSON"); }
      if (!snapshotData || typeof snapshotData !== "object" || Array.isArray(snapshotData)) throw badInput("Snapshot must contain a JSON object");
    }
    const payload: { name: string; csv: string; snapshot?: unknown } = { name: name.trim(), csv: csvText };
    if (snapshotData !== undefined) payload.snapshot = snapshotData;
    const result = await runWorkspace(["batch-create"], payload);
    return Response.json(result, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) { return jsonError(error); }
}
