import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { TaskPrepPage } from "./TaskPrepPage";
import "../styles.css";
import "./tasks.css";

const root = document.getElementById("root");
if (!root) throw new Error("缺少 #root");

createRoot(root).render(
  <StrictMode>
    <TaskPrepPage />
  </StrictMode>,
);
