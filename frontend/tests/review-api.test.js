import { describe, expect, test } from "bun:test";
import { GET, POST } from "../src/app/api/batches/route.ts";
import { GET as getBatch, PATCH } from "../src/app/api/batches/[id]/route.ts";
import { POST as exportBatch } from "../src/app/api/batches/[id]/export/route.ts";

const host = "127.0.0.1:3001";
const base = `http://${host}`;
const missingId = "00000000-0000-4000-8000-000000000000";
const context = (id = missingId) => ({ params: Promise.resolve({ id }) });
const request = (url, init = {}) => new Request(`${base}${url}`, {
  ...init,
  headers: { host, ...init.headers },
});

describe("local review HTTP boundary", () => {
  test("rejects remote hosts and cross-site writes", async () => {
    const remote = await GET(request("/api/batches", { headers: { host: "attacker.example" } }));
    expect(remote.status).toBe(403);
    for (const headers of [
      { origin: "https://attacker.example" },
      { origin: "http://127.0.0.1:9999" },
      { "sec-fetch-site": "cross-site" },
      { origin: "null" },
    ]) {
      const response = await POST(request("/api/batches", { method: "POST", headers }));
      expect(response.status).toBe(403);
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
  });

  test("rejects paths and malformed revision payloads before invoking Python", async () => {
    const invalid = await getBatch(request("/api/batches/invalid"), context("../catalog.json"));
    expect(invalid.status).toBe(400);
    for (const body of ["{", "null", "[]", '{"revision":true}', '{"revision":-1}']) {
      const response = await exportBatch(request(`/api/batches/${missingId}/export`, {
        method: "POST", headers: { "content-type": "application/json" }, body,
      }), context());
      expect(response.status).toBe(400);
      expect((await response.json()).error.code).toBe("invalid_input");
    }
    const save = await PATCH(request(`/api/batches/${missingId}`, {
      method: "PATCH", headers: { "content-type": "application/json" },
      body: "{",
    }), context());
    expect(save.status).toBe(400);
  });

  test("rejects missing and malformed uploads with useful errors", async () => {
    const form = new FormData();
    form.set("name", "Test batch");
    let response = await POST(request("/api/batches", { method: "POST", body: form }));
    expect(response.status).toBe(400);
    form.set("csv", new File(["brand,name,status\nA,B,success\n"], "products.csv"));
    form.set("snapshot", new File(["{"], "catalog.json"));
    response = await POST(request("/api/batches", { method: "POST", body: form }));
    expect(response.status).toBe(400);
    expect((await response.json()).error.message).toContain("JSON");
  });

  test("missing persisted batch returns a structured 404 through Python", async () => {
    const response = await getBatch(request(`/api/batches/${missingId}`), context());
    expect(response.status).toBe(404);
    expect((await response.json()).error.code).toBe("not_found");
  });
});
