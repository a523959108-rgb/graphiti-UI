import {
  hasGroupOverride,
  keepBoundEpisodes,
  keepBoundFacts,
  normalizeEpisodeUuids,
  presentProjectEpisode,
  presentProjectFact,
  projectGroupOverrideMessage,
  SettingsError,
  type MemoryFact,
  type ProjectEpisodeView,
  type ProjectFactView,
  type ProjectSourceGap,
  type SampleMemory,
} from "@graphiti-ui/domain";
import { McpCallError } from "@graphiti-ui/domain";
import { queryFacts } from "./factQuery.js";
import { loadFactByUuid, traceEpisodes } from "./graphRequest.js";

type ToolCaller = (name: string, args: Record<string, unknown>, timeoutMs?: number) => Promise<unknown>;

export interface ProjectQueryResult {
  ok: true;
  groupId: string;
  empty: boolean;
  facts: ProjectFactView[];
}

export interface ProjectFactLookup {
  ok: true;
  groupId: string;
  found: boolean;
  uuid: string;
  fact: ProjectFactView | null;
}

export interface ProjectTraceResult {
  ok: true;
  groupId: string;
  episodes: ProjectEpisodeView[];
  missing: ProjectSourceGap[];
  rangeNote: string;
  facts: ProjectFactView[];
  provenanceNote: string;
}

export interface ProjectMemoryService {
  readonly groupId: string;
  readonly mode: "live" | "sample";
  query(project: string, limit: number | undefined): Promise<ProjectQueryResult>;
  getFact(uuid: string): Promise<ProjectFactLookup>;
  trace(uuids: unknown): Promise<ProjectTraceResult>;
}

export function createProjectMemoryService(input: {
  groupId: string;
  mode: "live" | "sample";
  sample: SampleMemory;
  callTool: ToolCaller;
  now: () => Date;
}): ProjectMemoryService {
  const groupId = input.groupId;
  const base = {
    mode: input.mode,
    groupId,
    sample: input.sample,
    callTool: input.callTool,
  };

  return {
    groupId,
    mode: input.mode,
    async query(project, limit) {
      const facts = await queryFacts({ ...base, query: project, limit: limit ?? 10 });
      const kept = verifyFacts(facts, groupId, input.now());
      return { ok: true, groupId, empty: kept.length === 0, facts: kept };
    },
    async getFact(uuid) {
      const id = uuid.trim();
      if (!id) throw new SettingsError("事实 UUID 不能是空的");
      const fact = await loadFactByUuid(base, id);
      if (!fact || fact.group_id !== groupId) {
        return { ok: true, groupId, found: false, uuid: id, fact: null };
      }
      return { ok: true, groupId, found: true, uuid: id, fact: presentProjectFact(fact, input.now()) };
    },
    async trace(uuids) {
      const ids = normalizeEpisodeUuids(uuids);
      if (ids.length === 0) throw new SettingsError("至少提供一个片段 UUID");
      const traced = await traceEpisodes({ ...base, uuids: ids, now: input.now() });
      if (isTimeoutText(traced.provenanceNote)) throw new McpCallError(traced.provenanceNote);
      const readable = new Map(keepBoundEpisodes(traced.episodes, groupId).map((episode) => [episode.uuid, episode]));
      const episodes: ProjectEpisodeView[] = [];
      const missing: ProjectSourceGap[] = [];
      for (const uuid of ids) {
        const episode = readable.get(uuid);
        if (episode) episodes.push(presentProjectEpisode(episode));
        else missing.push({ uuid, rangeNote: traced.rangeNote });
      }
      return {
        ok: true,
        groupId,
        episodes,
        missing,
        rangeNote: traced.rangeNote,
        facts: verifyFacts(traced.facts, groupId, input.now()),
        provenanceNote: traced.provenanceNote,
      };
    },
  };
}

export function assertNoGroupOverride(args: unknown, groupId: string): void {
  if (hasGroupOverride(args)) throw new SettingsError(projectGroupOverrideMessage(groupId));
}

function verifyFacts(facts: MemoryFact[], groupId: string, now: Date): ProjectFactView[] {
  return keepBoundFacts(facts, groupId).map((fact) => presentProjectFact(fact, now));
}

function isTimeoutText(value: string): boolean {
  return /timeout|超时/i.test(value);
}
