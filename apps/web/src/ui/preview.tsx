import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import "../styles.css";
import { Button } from "./Button";
import { Feedback } from "./Feedback";
import { SelectableList } from "./SelectableList";
import { StatusLabel } from "./StatusLabel";
import { Workspace } from "./Workspace";

const ROWS = [
  { id: "rest", title: "未选中", meta: "默认行" },
  { id: "current", title: "选中行：深绿左边线，淡绿底", meta: "键盘上下键可移动" },
  { id: "long", title: "长中文会换行，而不是被裁成一行。这条用来看行高是否还能读完。", meta: "辅助信息 12/16" },
];

function ComponentPreview() {
  const [selected, setSelected] = useState(ROWS[1]?.id ?? null);
  const [open, setOpen] = useState(true);
  const current = ROWS.find((row) => row.id === selected) ?? null;
  return (
    <main className="ui-preview">
      <header className="page-head">
        <h2>组件状态</h2>
        <p>开发预览，使用和应用相同的样式。这里只展示共享组件，不进入正式导航。</p>
      </header>
      <div className="ui-preview-grid">
        <section>
          <h3 className="ui-section-title">按钮</h3>
          <div className="ui-preview-row">
            <Button>主按钮</Button>
            <Button variant="secondary">次按钮</Button>
            <Button variant="text">文字按钮</Button>
            <Button disabled>禁用</Button>
            <Button loading>加载中</Button>
            <Button variant="secondary" aria-label="复制标识">
              <span aria-hidden="true">⧉</span>
            </Button>
          </div>
        </section>
        <section>
          <h3 className="ui-section-title">状态</h3>
          <div className="ui-preview-row">
            <StatusLabel tone="success">当前有效</StatusLabel>
            <StatusLabel tone="warning">待核对</StatusLabel>
            <StatusLabel tone="danger">已失效</StatusLabel>
            <StatusLabel tone="neutral">尚未生效</StatusLabel>
            <StatusLabel tone="warning">样例</StatusLabel>
            <StatusLabel tone="success">实时</StatusLabel>
            <StatusLabel tone="neutral">离线</StatusLabel>
          </div>
        </section>
        <Workspace
          listLabel="组件列表示例"
          detailLabel="组件详情示例"
          listTitle="列表"
          detailTitle="详情"
          detailOpen={open}
          onCloseDetail={() => setOpen(false)}
          list={
            <SelectableList
              items={ROWS}
              getKey={(row) => row.id}
              selectedKey={selected}
              onSelect={(row) => {
                setSelected(row.id);
                setOpen(true);
              }}
              label="组件行"
              renderItem={(row) => (
                <>
                  <span className="ui-row-title">{row.title}</span>
                  <span className="ui-row-meta">{row.meta}</span>
                </>
              )}
            />
          }
          detail={current ? <p className="ui-evidence-body">{current.title}</p> : <Feedback tone="empty" title="未选中" />}
        />
        <section className="ui-preview-grid">
          <Feedback tone="loading" title="正在读取" />
          <Feedback tone="empty" title="没有结果">
            换一个条件后再查。
          </Feedback>
          <Feedback tone="error" title="请求失败">
            这次没有返回数据。
          </Feedback>
          <Feedback tone="unreadable" title="来源不可读">
            正文读不到时仍保留标识。
          </Feedback>
        </section>
      </div>
    </main>
  );
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <ComponentPreview />
    </StrictMode>,
  );
}
