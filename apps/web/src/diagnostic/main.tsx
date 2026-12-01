import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { IntegrationDiagnosticPage } from "./IntegrationDiagnosticPage";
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
            <p>Graphiti 与 Codync 本机集成诊断。主界面左侧导航也有这一页。</p>
          </div>
        </div>
      </header>
      <div className="body">
        <div className="content">
          <IntegrationDiagnosticPage />
        </div>
      </div>
    </div>
  </StrictMode>,
);
