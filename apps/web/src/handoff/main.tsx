import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { HandoffPage } from "./HandoffPage";
import "../styles.css";
import "./handoff.css";

const root = document.getElementById("root");
if (!root) throw new Error("缺少 #root");

createRoot(root).render(
  <StrictMode>
    <div className="shell">
      <header className="topbar">
        <div className="brand">
          <div>
            <h1>Graphiti 共享记忆</h1>
            <p>多 Agent 交接单预览。这一页还没有接进工作台主导航。</p>
          </div>
        </div>
      </header>
      <div className="body">
        <div className="content">
          <HandoffPage />
        </div>
      </div>
    </div>
  </StrictMode>,
);
