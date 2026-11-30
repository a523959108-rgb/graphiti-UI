import type { ReviewFact } from "@graphiti-ui/domain";

export interface ReviewHandoff {
  origin: "query" | "graph";
  facts: ReviewFact[];
}

export interface ReviewBundle extends ReviewHandoff {
  nonce: number;
}
