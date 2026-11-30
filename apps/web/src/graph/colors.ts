const LABEL_COLORS: Record<string, string> = {
  Entity: "#8a8175",
  Person: "#2c6e9b",
  Location: "#1f7a6b",
  Object: "#b5762a",
  Event: "#c4622d",
  Document: "#6b4c38",
  Preference: "#3d7a46",
  Procedure: "#3e5c78",
  Requirement: "#a33b3b",
  Topic: "#6a4c93",
  Unresolved: "#9a9288",
};

export function primaryLabel(labels: string[]): string {
  return labels.find((label) => label !== "Entity") ?? labels[0] ?? "Entity";
}

export function colorFor(labels: string[]): string {
  const label = primaryLabel(labels);
  return LABEL_COLORS[label] ?? "#5e6a78";
}

export const STATE_LABEL = {
  active: "仍有效",
  superseded: "已被取代",
  retracted: "已撤回",
} as const;
