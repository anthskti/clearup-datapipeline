import type { RunDetail, RunInput, RunSummary } from "@/types/runs";

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, cache: "no-store" });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: { message?: string } } | null;
    throw new Error(body?.error?.message ?? `Request failed (${response.status})`);
  }
  return response.json() as Promise<T>;
}

export const runsApi = {
  async list(): Promise<RunSummary[]> { return (await request<{ runs: RunSummary[] }>("/api/runs")).runs; },
  get: (id: string) => request<RunDetail>(`/api/runs/${encodeURIComponent(id)}`),
  create: (input: { merchant: "yesstyle" | "sephora"; name?: string; products: RunInput[] }) => request<RunDetail>("/api/runs", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input) }),
  retry: (id: string) => request<RunDetail>(`/api/runs/${encodeURIComponent(id)}/retry`, { method: "POST" }),
  review: (id: string, snapshot?: File) => {
    const form = snapshot ? new FormData() : undefined;
    if (form && snapshot) form.set("snapshot", snapshot);
    return request<{ id: string }>(`/api/runs/${encodeURIComponent(id)}/review`, { method: "POST", body: form });
  },
};
