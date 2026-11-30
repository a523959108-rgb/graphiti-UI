import type { ReviewFact } from "@graphiti-ui/domain";

export interface TimelineEntityRef {
  uuid: string;
  name: string;
  groupId: string;
  labels: string[];
}

export interface TimelineHandoff {
  origin: "graph" | "query";
  entity: TimelineEntityRef;
  facts: ReviewFact[];
}

export interface TimelineBundle extends TimelineHandoff {
  nonce: number;
}
