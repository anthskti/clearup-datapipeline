import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

const MAX_STDOUT = 64 * 1024 * 1024;
const MAX_STDERR = 64 * 1024;
const MAX_STDIN = 31 * 1024 * 1024;

function findRepoRoot(start: string): string {
  let current = path.resolve(start);
  while (true) {
    if (existsSync(path.join(current, "pyproject.toml")) && existsSync(path.join(current, "src", "datascraper"))) return current;
    const parent = path.dirname(current);
    if (parent === current) throw new Error("Could not locate the datascraper repository");
    current = parent;
  }
}

// Resolve from the fixed server process cwd (frontend locally, repo root if deployed
// from the monorepo root), never from a request parameter.
const repoRoot = findRepoRoot(process.cwd());

export type WorkspaceError = { code: string; message: string };

export class WorkspaceCliError extends Error {
  constructor(readonly error: WorkspaceError, readonly exitCode: number | null) {
    super(error.message);
  }
}

export async function runWorkspace<T>(args: string[], input?: unknown, timeoutMs = 120_000): Promise<T> {
  const stdin = input === undefined ? undefined : Buffer.from(JSON.stringify(input), "utf8");
  if (stdin && stdin.length > MAX_STDIN) throw new WorkspaceCliError({ code: "invalid_input", message: "Request payload is too large" }, null);
  const envFile = path.join(repoRoot, ".env");
  const command = ["run", ...(existsSync(envFile) ? ["--env-file", envFile] : []), "python", "-m", "datascraper.workspace", ...args];

  return new Promise<T>((resolve, reject) => {
    const child = spawn("uv", command, {
      cwd: repoRoot,
      shell: false,
      env: process.env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let stdoutLength = 0;
    let stderrLength = 0;
    let settled = false;
    const finishError = (error: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill("SIGKILL");
      reject(error);
    };
    const timer = setTimeout(() => finishError(new WorkspaceCliError({ code: "timeout", message: "Workspace operation timed out" }, null)), timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => {
      stdoutLength += chunk.length;
      if (stdoutLength > MAX_STDOUT) return finishError(new WorkspaceCliError({ code: "output_limit", message: "Workspace response exceeded the size limit" }, null));
      stdout.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderrLength += chunk.length;
      if (stderrLength <= MAX_STDERR) stderr.push(chunk);
    });
    child.on("error", () => finishError(new WorkspaceCliError({ code: "unavailable", message: "Could not start the workspace command" }, null)));
    child.stdin.on("error", () => { /* the child may exit before consuming its bounded input */ });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0) {
        try {
          const parsed = JSON.parse(Buffer.concat(stderr).toString("utf8")) as { error?: WorkspaceError };
          if (parsed.error && typeof parsed.error.code === "string" && typeof parsed.error.message === "string") {
            reject(new WorkspaceCliError(parsed.error, code));
            return;
          }
        } catch { /* redact unstructured stderr */ }
        reject(new WorkspaceCliError({ code: "workspace_error", message: "Workspace operation failed" }, code));
        return;
      }
      try { resolve(JSON.parse(Buffer.concat(stdout).toString("utf8")) as T); }
      catch { reject(new WorkspaceCliError({ code: "invalid_response", message: "Workspace returned an invalid response" }, code)); }
    });
    if (stdin) child.stdin.end(stdin);
    else child.stdin.end();
  });
}

export function errorStatus(error: unknown): { status: number; body: { error: WorkspaceError } } {
  if (error instanceof WorkspaceCliError) {
    const status = ({ revision_conflict: 409, stale_review: 409, run_active: 409, run_not_finished: 409, invalid_input: 400, not_found: 404, database_error: 503 } as Record<string, number>)[error.error.code] ?? 500;
    return { status, body: { error: error.error } };
  }
  return { status: 500, body: { error: { code: "internal_error", message: "Request failed" } } };
}

export function jsonError(error: unknown): Response {
  const result = errorStatus(error);
  return Response.json(result.body, { status: result.status, headers: { "Cache-Control": "no-store" } });
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

export function checkLocalRequest(request: Request, mutate = false): Response | null {
  const host = request.headers.get("host")?.trim().toLowerCase();
  if (!host) return Response.json({ error: { code: "invalid_host", message: "A local Host header is required" } }, { status: 403, headers: { "Cache-Control": "no-store" } });
  let hostname: string;
  try { hostname = new URL(`http://${host}`).hostname.toLowerCase(); }
  catch { return Response.json({ error: { code: "invalid_host", message: "Invalid Host header" } }, { status: 403, headers: { "Cache-Control": "no-store" } }); }
  if (!LOOPBACK_HOSTS.has(hostname)) return Response.json({ error: { code: "forbidden_host", message: "This service only accepts local requests" } }, { status: 403, headers: { "Cache-Control": "no-store" } });
  if (!mutate) return null;

  const site = request.headers.get("sec-fetch-site")?.toLowerCase();
  if (site === "cross-site") return Response.json({ error: { code: "cross_site", message: "Cross-site requests are not allowed" } }, { status: 403, headers: { "Cache-Control": "no-store" } });
  const origin = request.headers.get("origin");
  if (origin) {
    try {
      const parsed = new URL(origin);
      const requestHost = new URL(`http://${host}`);
      if (parsed.protocol !== "http:" || !LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase()) || parsed.host.toLowerCase() !== requestHost.host.toLowerCase()) throw new Error();
    } catch {
      return Response.json({ error: { code: "cross_site", message: "Origin must match the local request host" } }, { status: 403, headers: { "Cache-Control": "no-store" } });
    }
  }
  return null;
}

export async function readLimitedBody(request: Request, maxBytes: number): Promise<Buffer> {
  const length = request.headers.get("content-length");
  if (length && (!/^\d+$/.test(length) || Number(length) > maxBytes)) throw new WorkspaceCliError({ code: "invalid_input", message: "Request body is too large" }, null);
  if (!request.body) return Buffer.alloc(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new WorkspaceCliError({ code: "invalid_input", message: "Request body is too large" }, null);
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  return Buffer.concat(chunks, size);
}

export async function readJson(request: Request, maxBytes = 1024 * 1024): Promise<unknown> {
  const bytes = await readLimitedBody(request, maxBytes);
  try { return JSON.parse(bytes.toString("utf8")); }
  catch { throw new WorkspaceCliError({ code: "invalid_input", message: "Request body must be valid JSON" }, null); }
}

export function validId(id: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id);
}

export function badInput(message: string): WorkspaceCliError {
  return new WorkspaceCliError({ code: "invalid_input", message }, null);
}
