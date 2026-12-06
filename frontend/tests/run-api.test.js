import { describe, expect, test } from "bun:test";
import { GET as listRuns, POST as createRun } from "../src/app/api/runs/route.ts";
import { GET as getRun } from "../src/app/api/runs/[id]/route.ts";
import { POST as retryRun } from "../src/app/api/runs/[id]/retry/route.ts";
import { POST as reviewRun } from "../src/app/api/runs/[id]/review/route.ts";

const host = "127.0.0.1:3001";
const base = `http://${host}`;
const missingId = "00000000-0000-4000-8000-000000000000";
const context = (id = missingId) => ({ params: Promise.resolve({ id }) });
const request = (url, init = {}) => new Request(`${base}${url}`, {
  ...init,
  headers: { host, ...init.headers },
});

describe("local run HTTP boundary", () => {
  test("rejects cross-site writes", async () => {
    const remote = await listRuns(request("/api/runs", { headers: { host: "attacker.example" } }));
    expect(remote.status).toBe(403);
    for (const headers of [
      { origin: "https://attacker.example" },
      { origin: "http://127.0.0.1:9999" },
      { "sec-fetch-site": "cross-site" },
      { origin: "null" },
    ]) {
      const response = await createRun(request("/api/runs", { method: "POST", headers }));
      expect(response.status).toBe(403);
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
  });

  test("rejects invalid IDs and malformed route payloads before Python", async () => {
    expect((await getRun(request("/api/runs/nope"), context("../catalog.json"))).status).toBe(400);
    expect((await retryRun(request(`/api/runs/${missingId}/retry`, { method: "POST" }), context("not-a-uuid"))).status).toBe(400);
    for (const body of ["null", "[]", "{", JSON.stringify({ merchant: "amazon", products: [{ name: "X" }] }), JSON.stringify({ merchant: "yesstyle", products: [{ name: "X", path: "../x" }] }), JSON.stringify({ merchant: "yesstyle", products: [] }), JSON.stringify({ merchant: "yesstyle", products: Array(501).fill({ name: "X" }) })]) {
      const response = await createRun(request("/api/runs", {
        method: "POST", headers: { "content-type": "application/json" }, body,
      }));
      expect(response.status).toBe(400);
      expect((await response.json()).error.code).toBe("invalid_input");
    }
  });

  test("rejects malformed review snapshots before Python", async () => {
    const form = new FormData();
    form.set("snapshot", new File(["{"], "snapshot.json", { type: "application/json" }));
    const response = await reviewRun(request(`/api/runs/${missingId}/review`, { method: "POST", body: form }), context());
    expect(response.status).toBe(400);
    expect((await response.json()).error.message).toContain("UTF-8 JSON");
  });

  test("missing persisted run returns a structured 404 through Python", async () => {
    const response = await getRun(request(`/api/runs/${missingId}`), context());
    expect(response.status).toBe(404);
    expect((await response.json()).error.code).toBe("not_found");
  });

  test("empty POST streams reach the retry and review commands", async () => {
    for (const [action, handler] of [["retry", retryRun], ["review", reviewRun]]) {
      const response = await handler(request(`/api/runs/${missingId}/${action}`, {
        method: "POST", body: "",
      }), context());
      expect(response.status).toBe(404);
      expect((await response.json()).error.code).toBe("not_found");
    }
  });
});
