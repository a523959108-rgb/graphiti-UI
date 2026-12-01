import { useState } from "react";
import type { BotChoice as BotChoiceModel, BotSuggestResult } from "@graphiti-ui/domain";
import { Button, Feedback, SelectableList, StatusLabel, Workspace, type FeedbackTone, type StatusTone } from "../ui";

const STATUS_TONE: Record<Exclude<BotSuggestResult["status"], "ready">, FeedbackTone> = {
  disconnected: "error",
  unknown: "unreadable",
  "read-only": "unreadable",
  none: "empty",
};

function choiceTone(choice: BotChoiceModel): StatusTone {
  if (choice.recommended) return "success";
  if (!choice.selectable) return "danger";
  return "neutral";
}

function choiceMark(choice: BotChoiceModel): string {
  if (choice.recommended) return "建议";
  if (!choice.selectable) return "不可选";
  return choice.level;
}

export function BotChoice({
  result,
  selectedId,
  confirmed,
  onSelect,
  onConfirm,
}: {
  result: BotSuggestResult;
  selectedId: string | null;
  confirmed: boolean;
  onSelect: (choice: BotChoiceModel) => void;
  onConfirm: (choice: BotChoiceModel) => void;
}) {
  const [detailOpen, setDetailOpen] = useState(true);
  const selected = result.choices.find((item) => item.botId === selectedId) ?? null;
  const confirmedHere = confirmed && selected?.selectable === true;

  return (
    <div className="dispatch-bots">
      {result.status !== "ready" ? (
        <Feedback tone={STATUS_TONE[result.status]} title={result.statusLabel}>
          {result.statusDetail}
        </Feedback>
      ) : (
        <p className="ui-meta">{result.statusDetail}</p>
      )}
      {result.choices.length > 0 ? (
        <Workspace
          listLabel={`选${result.roleLabel} Bot`}
          detailLabel={`确认${result.roleLabel} Bot`}
          listTitle={`选 Bot · ${result.roleLabel}`}
          detailTitle="确认"
          detailOpen={detailOpen}
          onCloseDetail={() => setDetailOpen(false)}
          list={
            <SelectableList
              items={result.choices}
              getKey={(item) => item.botId}
              selectedKey={selected?.botId ?? null}
              label={`选${result.roleLabel} Bot`}
              onSelect={(item) => {
                setDetailOpen(true);
                onSelect(item);
              }}
              renderItem={(item) => (
                <>
                  <span className="ui-row-title">{item.name}</span>
                  <span className="ui-row-meta">
                    <StatusLabel tone={choiceTone(item)}>{choiceMark(item)}</StatusLabel>
                    <span className="ui-mono">{item.botId}</span>
                  </span>
                  <span className="ui-meta">{item.reasons.join("")}</span>
                </>
              )}
            />
          }
          detail={
            selected ? (
              <>
                <StatusLabel tone={confirmedHere ? "success" : choiceTone(selected)}>
                  {confirmedHere ? "已确认" : choiceMark(selected)}
                </StatusLabel>
                <dl className="ui-definition">
                  <dt>角色</dt>
                  <dd>{result.roleLabel}</dd>
                  <dt>Bot</dt>
                  <dd>
                    {selected.name} · <span className="ui-mono">{selected.botId}</span>
                  </dd>
                  <dt>目录</dt>
                  <dd className="ui-mono">{selected.launchFolder || "没有目录"}</dd>
                  <dt>授权</dt>
                  <dd>{selected.level}</dd>
                </dl>
                {selected.reasons.map((reason) => (
                  <p key={reason} className="ui-meta">
                    {reason}
                  </p>
                ))}
                <div className="button-row">
                  <Button
                    disabled={!selected.selectable || confirmedHere}
                    aria-label={confirmedHere ? `已确认${result.roleLabel} Bot` : `确认使用这个${result.roleLabel} Bot`}
                    onClick={() => onConfirm(selected)}
                  >
                    {confirmedHere ? "已确认" : `确认使用这个${result.roleLabel} Bot`}
                  </Button>
                </div>
                {selected.selectable ? (
                  <p className="ui-meta">确认只记下这次选择，还不会派单。</p>
                ) : (
                  <p className="ui-meta">这个 Bot 不会被派出去。</p>
                )}
              </>
            ) : (
              <Feedback tone="empty" title="还没有选中 Bot">
                从左边选择一个 Bot，再在这里确认。
              </Feedback>
            )
          }
        />
      ) : null}
    </div>
  );
}
