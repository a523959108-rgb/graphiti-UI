/// <reference types="vite/client" />

interface Window {
  graphitiWorkbench?: { openModelSettings: () => Promise<void> };
}
