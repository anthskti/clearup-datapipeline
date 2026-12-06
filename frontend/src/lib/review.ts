import type { BatchDetail, BatchSummary, Decision } from "@/types/review";

type ApiError = Error & { status?: number; code?: string };
async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, cache: "no-store" });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: { code?: string; message?: string } } | null;
    const error = new Error(body?.error?.message ?? `Request failed (${response.status})`) as ApiError;
    error.status = response.status;
    error.code = body?.error?.code;
    throw error;
  }
  return response.json() as Promise<T>;
}

export type ReviewApi = {
  listBatches(): Promise<BatchSummary[]>;
  getBatch(id: string): Promise<BatchDetail>;
  createBatch(form: FormData): Promise<BatchDetail>;
  saveDecision(id: string, revision: number, rowId: string, decision: Decision): Promise<BatchDetail>;
  exportBatch(id: string, revision: number): Promise<{ blob: Blob; filename: string }>;
};

export const reviewApi: ReviewApi = {
  async listBatches() {
    const result = await request<{ batches: BatchSummary[] }>("/api/batches");
    return result.batches;
  },
  getBatch: (id) => request<BatchDetail>(`/api/batches/${encodeURIComponent(id)}`),
  createBatch: (form) => request<BatchDetail>("/api/batches", { method: "POST", body: form }),
  saveDecision: (id, revision, rowId, decision) => request<BatchDetail>(`/api/batches/${encodeURIComponent(id)}`, {
    method: "PATCH", headers: { "content-type": "application/json" },
    body: JSON.stringify({ rowId, revision, decision }),
  }),
  async exportBatch(id, revision) {
    const response = await fetch(`/api/batches/${encodeURIComponent(id)}/export`, {
      method: "POST", cache: "no-store", headers: { "content-type": "application/json" }, body: JSON.stringify({ revision }),
    });
    if (!response.ok) {
      const body = await response.json().catch(() => null) as { error?: { code?: string; message?: string } } | null;
      const error = new Error(body?.error?.message ?? `Export failed (${response.status})`) as ApiError;
      error.status = response.status; error.code = body?.error?.code; throw error;
    }
    const disposition = response.headers.get("content-disposition") ?? "";
    const filename = /filename="?([^";]+)"?/.exec(disposition)?.[1] ?? "approved-products.csv";
    return { blob: await response.blob(), filename };
  },
};
