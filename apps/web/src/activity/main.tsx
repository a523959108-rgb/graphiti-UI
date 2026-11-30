import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ActivityPage } from "./ActivityPage";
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
            <p>记忆活动流预览。左侧导航还没有这一项，主界面合并后再接上。</p>
          </div>
        </div>
      </header>
      <div className="body">
        <div className="content">
          <ActivityPage />
        </div>
      </div>
    </div>
  </StrictMode>,
);
