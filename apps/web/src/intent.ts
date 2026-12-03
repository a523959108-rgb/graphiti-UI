import type { MemoryEpisode, MemoryFact, MemoryNode } from "@graphiti-ui/domain";
import type { AsOfSelection } from "./p2";

export type GraphJumpKind = "search" | "fact" | "node" | "episode";
export type QueryTab = "facts" | "nodes" | "episodes";

export interface MemorySearch {
  query: string;
  groupId: string;
  fromWrite: boolean;
}

export interface GraphIntent {
  kind: GraphJumpKind;
  query: string;
  highlight: string | null;
  groupId: string;
  sourceTab?: QueryTab;
  limit?: number;
  episodeName?: string;
  asOf?: AsOfSelection;
  fact?: MemoryFact;
  node?: MemoryNode;
  episode?: MemoryEpisode;
  nonce: number;
}
