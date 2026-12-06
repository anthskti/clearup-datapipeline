export type ReviewField = "name" | "brand" | "category" | "labels" | "skinType" | "country" | "capacity" | "price" | "instructions" | "ingredients" | "imageUrls" | "averageRating" | "url" | "merchant" | "status" | "skinTypeSource";
export type Choice = "current" | "scraped";
export type DecisionStatus = "pending" | "approved" | "skipped";
export type Listing = { id: string; merchant: string; url: string; price: number | null; stock: boolean | null; region: string | null; currency: string | null };
export type CatalogProduct = {
  id: string; name: string; brand: string; category: string; capacity: string;
  labels: string[] | null; skinType: string[] | null; skinTypeSource: string | null;
  country: string | null; price: number | null; instructions: string[] | null;
  ingredients: string | null; imageUrls: string[] | null; averageRating: number | null;
  merchants: Listing[];
};
export type Candidate = { product: CatalogProduct; merchantListings: Listing[]; differences: Record<string, { current: unknown; scraped: unknown }> };
export type ReviewRow = {
  rowId: string; scraped: Record<string, string>; classification: "new" | "existing" | "review";
  reason: string | null; candidates: Candidate[];
};
export type Decision = { status: DecisionStatus; productId: string | null; choices: Partial<Record<ReviewField, Choice>>; resolved?: boolean };
export type BatchSummary = {
  id: string; name: string; createdAt: string; updatedAt: string; revision: number;
  catalogSource: "live" | "snapshot"; snapshotCapturedAt: string | null;
  counts: { new: number; existing: number; review: number };
  approvedCount: number; skippedCount: number; totalCount: number;
};
export type BatchDetail = BatchSummary & {
  comparison: { schemaVersion: 1; snapshotCapturedAt: string | null; counts: { new: number; existing: number; review: number }; rows: ReviewRow[] };
  decisions: Record<string, Decision>;
  eligibility: Record<string, string[]>;
};
