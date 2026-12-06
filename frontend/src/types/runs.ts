export type Merchant = "yesstyle" | "sephora";
export type RunStatus = "queued" | "running" | "completed" | "partial" | "failed" | "interrupted";
export type RunInput = { brand?: string; name?: string; url?: string };
export type RunSummary = {
  id: string; name: string; merchant: Merchant; status: RunStatus; createdAt: string;
  startedAt: string | null; finishedAt: string | null; totalCount: number; completedCount: number;
  successCount: number; failedCount: number; remainingCount: number; parentRunId: string | null;
  reviewBatchId: string | null; error: string | null;
};
export type RunDetail = RunSummary & { products: { brand: string; name: string; url: string }[]; logTail: string; logTruncated: boolean };
