import { badInput, checkLocalRequest, jsonError, readJson, runWorkspace } from "@/lib/server/workspace";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CREATE_FIELDS = new Set(["merchant", "name", "products"]);
const PRODUCT_FIELDS = new Set(["brand", "name", "url"]);

export async function GET(request: Request) {
  const blocked = checkLocalRequest(request);
  if (blocked) return blocked;
  try {
    const result = await runWorkspace<{ runs: unknown[] }>(["run-list"], undefined, 10_000);
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return jsonError(error); }
}

export async function POST(request: Request) {
  const blocked = checkLocalRequest(request, true);
  if (blocked) return blocked;
  try {
    if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) throw badInput("Expected application/json");
    const payload = await readJson(request) as Record<string, unknown>;
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw badInput("Request must be a JSON object");
    if (Object.keys(payload).some((key) => !CREATE_FIELDS.has(key))) throw badInput("Request contains an unsupported field");
    if (payload.merchant !== "yesstyle" && payload.merchant !== "sephora") throw badInput("Merchant must be yesstyle or sephora");
    if (!Array.isArray(payload.products) || payload.products.length < 1 || payload.products.length > 500) throw badInput("Products must contain between 1 and 500 items");
    if (payload.name !== undefined && (typeof payload.name !== "string" || payload.name.length > 200)) throw badInput("Name must be a string of at most 200 characters");
    for (const product of payload.products) {
      if (!product || typeof product !== "object" || Array.isArray(product)) throw badInput("Each product must be an object");
      const fields = product as Record<string, unknown>;
      if (Object.keys(fields).some((key) => !PRODUCT_FIELDS.has(key))) throw badInput("Product contains an unsupported field");
      if (Object.values(fields).some((value) => typeof value !== "string")) throw badInput("Product fields must be strings");
    }
    const result = await runWorkspace(["run-create"], payload);
    return Response.json(result, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) { return jsonError(error); }
}
