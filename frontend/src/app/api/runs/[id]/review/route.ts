import { badInput, checkLocalRequest, jsonError, readLimitedBody, runWorkspace, validId } from "@/lib/server/workspace";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type RouteContext = { params: Promise<{ id: string }> };

export async function POST(request: Request, context: RouteContext) {
  const blocked = checkLocalRequest(request, true);
  if (blocked) return blocked;
  try {
    const { id } = await context.params;
    if (!validId(id)) throw badInput("Run ID must be a UUID");
    let payload: { snapshot?: Record<string, unknown> } = {};
    const contentType = request.headers.get("content-type")?.toLowerCase() ?? "";
    if (contentType.startsWith("multipart/form-data;")) {
      const maxRequestBytes = 21 * 1024 * 1024;
      const contentLength = request.headers.get("content-length");
      if (contentLength && (!/^\d+$/.test(contentLength) || Number(contentLength) > maxRequestBytes)) throw badInput("Multipart request exceeds the 21 MB limit");
      const bytes = await readLimitedBody(request, maxRequestBytes);
      const formRequest = new Request(request.url, { method: "POST", headers: request.headers, body: new Blob([bytes as BlobPart]) });
      let form: FormData;
      try { form = await formRequest.formData(); }
      catch { throw badInput("Malformed multipart/form-data request"); }
      if ([...form.keys()].some((key) => key !== "snapshot")) throw badInput("Multipart request contains an unsupported field");
      const snapshot = form.get("snapshot");
      if (!(snapshot instanceof File)) throw badInput("Snapshot JSON file is required");
      if (snapshot.size > 20 * 1024 * 1024) throw badInput("Snapshot file exceeds the 20 MB limit");
      let parsed: unknown;
      try { parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await snapshot.arrayBuffer())); }
      catch { throw badInput("Snapshot must be valid UTF-8 JSON"); }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw badInput("Snapshot must contain a JSON object");
      payload = { snapshot: parsed as Record<string, unknown> };
    } else if ((await readLimitedBody(request, 1024)).length) {
      throw badInput("Review accepts no body or multipart/form-data with a snapshot file");
    }
    const result = await runWorkspace(["run-review", "--run-id", id], payload, 120_000);
    return Response.json(result, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) { return jsonError(error); }
}
