import { ProjectMemorySetupPanel } from "./ProjectMemorySetupPanel";
import { SourceAliasPage } from "./SourceAliasPage";

export function SettingsPage() {
  return (
    <div className="settings-stack">
      <ProjectMemorySetupPanel />
      <SourceAliasPage />
    </div>
  );
}
