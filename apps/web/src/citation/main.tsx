import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { CitationSamplePage } from "./CitationSamplePage";
import "../styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("缺少 #root");

createRoot(root).render(
  <StrictMode>
    <div className="shell">
      <header className="topbar">
        <div className="brand">
          <div>
            <h1>Graphiti 共享记忆</h1>
            <p>派单前引用检查样例。不进入左侧导航，任务预览页以后直接复用同一块面板。</p>
          </div>
        </div>
      </header>
      <div className="sample-strip" role="status">
        样例页：引用快照和核实都在本进程里完成。公共导航和任务草稿的接线交给最终集成者。
      </div>
      <div className="body">
        <main className="content">
          <CitationSamplePage />
        </main>
      </div>
    </div>
  </StrictMode>,
);
