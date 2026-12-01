import { useMemo, useState, type ReactNode } from "react";
import type { SourceAlias, SourceAliasImportPreview } from "@graphiti-ui/domain";
import { api } from "../api";
import { Button, Feedback, StatusLabel } from "../ui";
import {
  aliasExportText,
  aliasImportCanApply,
  aliasImportRequest,
  aliasRestoreNotice,
  parseAliasBackupText,
  previewAliasBackup,
  type SourceAliasCatalog,
} from "./sourceAliasBackup";

function agentLabel(name: string | null): string {
  return name ? name : "（取消映射）";
}

function keptMessage(message: string): string {
  if (message.includes("没有写入") || message.includes("已保留")) return message;
  return `${message}。已保留现有映射`;
}

function downloadAliasBackup(text: string): void {
  const blob = new Blob([text], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "source-aliases.json";
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

/**
 * 来源别名的本地导出和文件导入。
 * 读文件、生成下载都在浏览器里完成，请求里不带本机路径。
 */
export function SourceAliasBackupPanel({
  aliases,
  revision,
  groupId,
  onCatalog,
}: {
  aliases: readonly SourceAlias[];
  revision: string;
  groupId: string;
  onCatalog: (body: SourceAliasCatalog) => void;
}) {
  const [backup, setBackup] = useState<{ fileName: string; document: unknown } | null>(null);
  const [overwrite, setOverwrite] = useState<string[]>([]);
  const [readError, setReadError] = useState<string | null>(null);
  const [applyError, setApplyError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);

  const preview = useMemo(() => {
    if (!backup) return null;
    try {
      return { value: previewAliasBackup(aliases, backup.document), error: null as string | null };
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : "来源别名文件格式不对";
      return { value: null as SourceAliasImportPreview | null, error: keptMessage(message) };
    }
  }, [aliases, backup]);

  const selectedOverwrite = overwrite.filter((key) => preview?.value?.conflicts.some((item) => item.sourceDescription === key));
  const canApply = Boolean(preview?.value && aliasImportCanApply(preview.value, selectedOverwrite));

  function readChosenFile(file: File) {
    setNotice(null);
    setApplyError(null);
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const text = typeof reader.result === "string" ? reader.result : "";
        setBackup({ fileName: file.name, document: parseAliasBackupText(text) });
        setOverwrite([]);
        setReadError(null);
      } catch (caught) {
        setBackup(null);
        setReadError(keptMessage(caught instanceof Error ? caught.message : "这个文件无法读取"));
      }
    };
    reader.onerror = () => {
      setBackup(null);
      setReadError("这个文件无法读取，已保留现有映射");
    };
    reader.readAsText(file);
  }

  async function applyImport() {
    if (!backup || !preview?.value || !canApply) return;
    setApplying(true);
    setApplyError(null);
    setNotice(null);
    const request = aliasImportRequest({
      baseRevision: revision,
      document: backup.document,
      overwrite: selectedOverwrite,
      groupId,
    });
    try {
      const body = await api<SourceAliasCatalog>(request.path, {
        method: "POST",
        body: JSON.stringify(request.body),
      });
      onCatalog(body);
      setNotice(body.restore ? aliasRestoreNotice(body.restore) : "已写入映射。打开活动就能看到新的来源标签。");
    } catch (caught) {
      const message = keptMessage(caught instanceof Error ? caught.message : "来源映射没有写入");
      if (message.includes("已经变化")) {
        try {
          const fresh = await api<SourceAliasCatalog>(`/api/source-aliases?groupId=${encodeURIComponent(groupId)}`);
          onCatalog(fresh);
        } catch {
          // 刷新失败时仍留下刚才的错误，已保存的数据不会被这次请求改写。
        }
      }
      setApplyError(message);
    } finally {
      setApplying(false);
    }
  }

  const value = preview?.value;

  return (
    <section className="alias-backup" aria-label="备份与恢复">
      <h3 className="alias-section">备份与恢复</h3>
      <p className="hint">
        导出的文件只有版本和来源映射。选择本机 JSON 后先在浏览器里预览，再决定写入。比较是去掉首尾空白后的全文相等，前缀相近不会并成一条。重复的映射保持原样。冲突默认保留已保存的名称，勾选后才改成文件里的值。格式不对、或像密钥的行不会写入。
      </p>
      <div className="alias-backup-actions">
        <Button variant="secondary" onClick={() => downloadAliasBackup(aliasExportText(aliases))} disabled={!revision}>
          导出映射
        </Button>
        <label className="alias-backup-file">
          从文件导入
          <input
            type="file"
            accept="application/json,.json,.txt,text/plain"
            aria-label="从文件导入来源映射"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) readChosenFile(file);
            }}
          />
        </label>
      </div>
      {readError ? <Feedback tone="error" title="没有写入">{readError}</Feedback> : null}
      {applyError ? <Feedback tone="error" title="没有写入">{applyError}</Feedback> : null}
      {notice ? (
        <p className="alias-backup-note">
          <StatusLabel tone="success">已写入</StatusLabel>
          {notice}
        </p>
      ) : null}
      {backup && preview?.error ? <Feedback tone="error" title="没有写入">{preview.error}</Feedback> : null}
      {backup && value?.limitExceeded ? (
        <Feedback tone="error" title="没有写入">
          导入后的来源别名会超过 200 条，已保留现有映射。
        </Feedback>
      ) : null}
      {backup && value ? (
        <div className="alias-backup-preview" aria-live="polite">
          <p className="hint">已读取 {backup.fileName}。下面是和当前已保存映射的对照。</p>
          <PreviewBlock tone="success" title="将新增" count={value.additions.length}>
            {value.additions.length === 0 ? <p className="hint">没有</p> : null}
            {value.additions.map((item) => (
              <p key={item.sourceDescription} className="alias-backup-line">
                <span className="mono">{item.sourceDescription}</span>
                <span>→ {agentLabel(item.agentName)}</span>
              </p>
            ))}
          </PreviewBlock>
          <PreviewBlock tone="neutral" title="与已保存相同" count={value.duplicates.length}>
            {value.duplicates.length === 0 ? <p className="hint">没有</p> : null}
            {value.duplicates.map((item) => (
              <p key={item.sourceDescription} className="alias-backup-line">
                <span className="mono">{item.sourceDescription}</span>
                <span>仍是 {agentLabel(item.agentName)}</span>
              </p>
            ))}
          </PreviewBlock>
          <PreviewBlock tone="warning" title="与已保存冲突" count={value.conflicts.length}>
            {value.conflicts.length === 0 ? <p className="hint">没有。未勾选时会保留已保存的名称。</p> : null}
            {value.conflicts.map((item) => {
              const checked = selectedOverwrite.includes(item.sourceDescription);
              return (
                <div key={item.sourceDescription} className="alias-conflict">
                  <p className="mono alias-backup-line">{item.sourceDescription}</p>
                  <p className="hint">
                    已保存：{agentLabel(item.savedAgentName)}。文件中：{agentLabel(item.incomingAgentName)}。
                  </p>
                  <label className="alias-overwrite">
                    <input
                      type="checkbox"
                      checked={checked}
                      aria-label={`覆盖 ${item.sourceDescription}`}
                      onChange={(event) => {
                        setOverwrite((current) =>
                          event.target.checked
                            ? [...current, item.sourceDescription]
                            : current.filter((key) => key !== item.sourceDescription),
                        );
                      }}
                    />
                    改用文件中的名称
                  </label>
                </div>
              );
            })}
          </PreviewBlock>
          {value.rejected.length > 0 ? (
            <PreviewBlock tone="danger" title="不会写入" count={value.rejected.length}>
              {value.rejected.map((item) => (
                <p key={item.index} className="alias-backup-line">
                  第 {item.index} 条：{item.reason}
                </p>
              ))}
            </PreviewBlock>
          ) : null}
          {!canApply && value.additions.length === 0 && value.conflicts.length === 0 ? (
            <Feedback tone="empty" title={value.rejected.length > 0 ? "没有可以写入的映射" : "没有要写入的内容"}>
              {value.rejected.length > 0 ? "这些行不会写入，已保存的映射保持原样。" : "这份文件和已保存的映射一样。"}
            </Feedback>
          ) : null}
          <Button variant="primary" loading={applying} disabled={!canApply} onClick={() => void applyImport()}>
            {applying ? "写入中" : "写入映射"}
          </Button>
        </div>
      ) : null}
    </section>
  );
}

function PreviewBlock({
  tone,
  title,
  count,
  children,
}: {
  tone: "success" | "neutral" | "warning" | "danger";
  title: string;
  count: number;
  children: ReactNode;
}) {
  return (
    <div className="alias-backup-block">
      <h4>
        <StatusLabel tone={tone}>
          {title} {count}
        </StatusLabel>
      </h4>
      {children}
    </div>
  );
}
