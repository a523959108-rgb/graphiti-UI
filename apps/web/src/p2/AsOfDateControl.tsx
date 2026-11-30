import { useMemo } from "react";
import {
  AS_OF_LABEL,
  AS_OF_RULE,
  SAMPLE_DATE_WINDOW,
  asOfCutoff,
  countFactPhases,
  countLinkPhases,
  formatBeijingText,
  phaseOfFact,
  type TemporalPhase,
} from "@graphiti-ui/domain";
import type { GraphLink, MemoryFact } from "@graphiti-ui/domain";
import "./p2.css";

export interface AsOfSelection {
  asOfDate: string | null;
  phases: TemporalPhase[];
}

export const EMPTY_AS_OF: AsOfSelection = {
  asOfDate: null,
  phases: ["pending", "current", "expired"],
};

const PHASES: TemporalPhase[] = ["pending", "current", "expired"];

const PRESETS = [
  ["生效前", SAMPLE_DATE_WINDOW.before],
  ["生效中", SAMPLE_DATE_WINDOW.during],
  ["失效后", SAMPLE_DATE_WINDOW.after],
] as const;

export function AsOfDateControl({
  value,
  onChange,
  facts,
  links,
}: {
  value: AsOfSelection;
  onChange: (next: AsOfSelection) => void;
  facts?: Array<Pick<MemoryFact, "valid_at" | "invalid_at">>;
  links?: Array<Pick<GraphLink, "validAt" | "invalidAt">>;
}) {
  const reading = useMemo(() => {
    if (!value.asOfDate) return null;
    try {
      const cutoff = asOfCutoff(value.asOfDate);
      const phase = phaseOfFact(
        { valid_at: SAMPLE_DATE_WINDOW.validAt, invalid_at: SAMPLE_DATE_WINDOW.invalidAt },
        cutoff,
      );
      return {
        cutoff: formatBeijingText(cutoff.toISOString()),
        sample: AS_OF_LABEL[phase],
        facts: facts ? countFactPhases(facts, value.asOfDate) : null,
        links: links ? countLinkPhases(links, value.asOfDate) : null,
      };
    } catch (error) {
      return { error: error instanceof Error ? error.message : "截至日期无效" };
    }
  }, [facts, links, value.asOfDate]);

  function toggle(phase: TemporalPhase) {
    const selected = value.phases.includes(phase);
    if (selected && value.phases.length === 1) return;
    const phases = PHASES.filter((item) => (item === phase ? !selected : value.phases.includes(item)));
    onChange({ ...value, phases });
  }

  return (
    <section className="p2-panel" aria-label="截至某日">
      <h3>截至某日</h3>
      <p className="p2-note">{AS_OF_RULE}</p>
      <div className="p2-row">
        <label>
          截至日期
          <input
            aria-label="截至日期"
            type="date"
            value={value.asOfDate ?? ""}
            onChange={(event) => onChange({ ...value, asOfDate: event.target.value || null })}
          />
        </label>
        <button className="btn btn-ghost" type="button" onClick={() => onChange({ ...value, asOfDate: null })}>
          不按日期筛选
        </button>
        {PRESETS.map(([label, date]) => (
          <button
            key={date}
            className={value.asOfDate === date ? "btn" : "btn btn-ghost"}
            type="button"
            onClick={() => onChange({ ...value, asOfDate: date })}
          >
            样例{label} {date}
          </button>
        ))}
      </div>
      <div className="p2-row" role="group" aria-label="要留下的时间状态">
        {PHASES.map((phase) => (
          <label key={phase} className="check chip">
            <input
              type="checkbox"
              checked={value.phases.includes(phase)}
              onChange={() => toggle(phase)}
            />
            {AS_OF_LABEL[phase]}
          </label>
        ))}
      </div>
      {reading && "error" in reading ? <p className="banner banner-danger">{reading.error}</p> : null}
      {reading && "cutoff" in reading ? (
        <p className="p2-note">
          截止时刻 {reading.cutoff}。样例日期窗（生效 {formatBeijingText(SAMPLE_DATE_WINDOW.validAt)}，失效{" "}
          {formatBeijingText(SAMPLE_DATE_WINDOW.invalidAt)}，另有 expired_at 但不参与）此刻是
          <span className="p2-status"> {reading.sample}</span>。
          {reading.facts ? (
            <>
              {" "}
              已加载事实的分布：尚未生效 {reading.facts.pending}，当时有效 {reading.facts.current}，已失效 {reading.facts.expired}。
            </>
          ) : null}
          {reading.links ? (
            <>
              {" "}
              当前子图的分布：尚未生效 {reading.links.pending}，当时有效 {reading.links.current}，已失效 {reading.links.expired}。
            </>
          ) : null}
        </p>
      ) : (
        <p className="p2-note">还没有选择日期。已加载的结果保持原样，不会为此再查一次 MCP。</p>
      )}
    </section>
  );
}
