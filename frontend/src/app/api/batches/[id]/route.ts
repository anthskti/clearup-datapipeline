import { badInput, checkLocalRequest, jsonError, readJson, runWorkspace, validId } from "@/lib/server/workspace";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type RouteContext = { params: Promise<{ id: string }> };

async function batchId(context: RouteContext): Promise<string> {
  const { id } = await context.params;
  if (!validId(id)) throw badInput("Batch ID must be a UUID");
  return id;
}

export async function GET(request: Request, context: RouteContext) {
  const blocked = checkLocalRequest(request);
  if (blocked) return blocked;
  try {
    const id = await batchId(context);
    const result = await runWorkspace(["batch-get", "--batch-id", id], undefined, 10_000);
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return jsonError(error); }
}

export async function PATCH(request: Request, context: RouteContext) {
  const blocked = checkLocalRequest(request, true);
  if (blocked) return blocked;
  try {
    const id = await batchId(context);
    const payload = await readJson(request) as Record<string, unknown>;
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw badInput("Request must be a JSON object");
    const decision = payload.decision as Record<string, unknown> | null;
    if (typeof payload.rowId !== "string" || !payload.rowId || !Number.isInteger(payload.revision) || (payload.revision as number) < 0 || !decision || typeof decision !== "object" || Array.isArray(decision)) throw badInput("rowId, revision, and decision are required");
    if (!["pending", "approved", "skipped"].includes(String(decision.status))) throw badInput("Decision status is invalid");
    if (decision.productId !== null && typeof decision.productId !== "string") throw badInput("productId must be a string or null");
    if (decision.resolved !== undefined && typeof decision.resolved !== "boolean") throw badInput("resolved must be a boolean when provided");
    if (!decision.choices || typeof decision.choices !== "object" || Array.isArray(decision.choices)) throw badInput("choices must be an object");
    for (const choice of Object.values(decision.choices as Record<string, unknown>)) {
      if (choice !== "current" && choice !== "scraped") throw badInput("Each field choice must be current or scraped");
    }
    const result = await runWorkspace(["batch-decide", "--batch-id", id], payload, 10_000);
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return jsonError(error); }
}
