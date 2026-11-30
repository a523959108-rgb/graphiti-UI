import type { MemoryReview } from "@graphiti-ui/domain";
import { api } from "../api";

export function loadMemoryReviews(): Promise<MemoryReview[]> {
  return api<{ reviews: MemoryReview[] }>("/api/memory-reviews").then((body) => body.reviews ?? []);
}

export function markMemoryReview(groupId: string, factUuids: string[]): Promise<MemoryReview[]> {
  return api<{ reviews: MemoryReview[] }>("/api/memory-reviews", {
    method: "PUT",
    body: JSON.stringify({ groupId, factUuids }),
  }).then((body) => body.reviews ?? []);
}

export function unmarkMemoryReview(groupId: string, factUuids: string[]): Promise<MemoryReview[]> {
  return api<{ reviews: MemoryReview[] }>("/api/memory-reviews", {
    method: "DELETE",
    body: JSON.stringify({ groupId, factUuids }),
  }).then((body) => body.reviews ?? []);
}
