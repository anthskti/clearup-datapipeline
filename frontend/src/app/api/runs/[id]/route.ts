import { badInput, checkLocalRequest, jsonError, runWorkspace, validId } from "@/lib/server/workspace";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type RouteContext = { params: Promise<{ id: string }> };

async function runId(context: RouteContext): Promise<string> {
  const { id } = await context.params;
  if (!validId(id)) throw badInput("Run ID must be a UUID");
  return id;
}

export async function GET(request: Request, context: RouteContext) {
  const blocked = checkLocalRequest(request);
  if (blocked) return blocked;
  try {
    const id = await runId(context);
    const result = await runWorkspace(["run-get", "--run-id", id], undefined, 10_000);
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return jsonError(error); }
}

