import { badInput, checkLocalRequest, jsonError, readJson, runWorkspace, validId } from "@/lib/server/workspace";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type RouteContext = { params: Promise<{ id: string }> };

export async function POST(request: Request, context: RouteContext) {
  const blocked = checkLocalRequest(request, true);
  if (blocked) return blocked;
  try {
    const { id } = await context.params;
    if (!validId(id)) throw badInput("Batch ID must be a UUID");
    const body = await readJson(request) as { revision?: unknown };
    if (!body || typeof body !== "object" || !Number.isInteger(body.revision) || (body.revision as number) < 0) throw badInput("Revision must be a non-negative integer");
    const result = await runWorkspace<{ filename: string; csv: string; rowCount: number }>(["batch-export", "--batch-id", id], body);
    if (typeof result.filename !== "string" || typeof result.csv !== "string" || !Number.isInteger(result.rowCount)) throw new Error("Invalid export response");
    const filename = result.filename.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/^\.+/, "") || "approved-products.csv";
    return new Response(result.csv, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${filename}"`, "Cache-Control": "no-store", "X-Export-Row-Count": String(result.rowCount) } });
  } catch (error) { return jsonError(error); }
}
