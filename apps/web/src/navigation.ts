export interface GraphFocusTarget {
  kind: "fact" | "node" | "episode";
  uuid: string;
}

export interface GraphIntent {
  query: string;
  groupId: string | null;
  focus: GraphFocusTarget | null;
  nonce: number;
}
