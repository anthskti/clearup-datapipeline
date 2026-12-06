import { checkLocalRequest, jsonError, readLimitedBody, runWorkspace, validId, badInput } from "@/lib/server/workspace";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type RouteContext = { params: Promise<{ id: string }> };

export async function POST(request: Request, context: RouteContext) {
  const blocked = checkLocalRequest(request, true);
  if (blocked) return blocked;
  try {
    const { id } = await context.params;
    if (!validId(id)) throw badInput("Run ID must be a UUID");
    if ((await readLimitedBody(request, 1024)).length) throw badInput("Retry does not accept a request body");
    const result = await runWorkspace(["run-retry", "--run-id", id]);
    return Response.json(result, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) { return jsonError(error); }
}
