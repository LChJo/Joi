import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import type { DigitalLifeApi } from "./api";
import { t } from "./i18n";

interface Workspace {
  api: DigitalLifeApi;
  workbenchId: string;
}

const Context = createContext<Workspace | null>(null);

// Cached Markdown trees can be mounted in more than one workspace.
export function MessagePaths({ api, workbenchId, children }: Workspace & { children: ReactNode }) {
  const workspace = useMemo(() => api.desktop && workbenchId ? { api, workbenchId } : null, [api, workbenchId]);
  return <Context.Provider value={workspace}>{children}</Context.Provider>;
}

export function MessagePath({ path }: { path: string }) {
  const workspace = useContext(Context);
  const [failed, setFailed] = useState<Workspace>();
  if (!workspace) return path;
  const open = async (mode: "OPEN" | "REVEAL") => {
    setFailed(undefined);
    try {
      await workspace.api.openConversationFile(workspace.workbenchId, path, mode);
    } catch {
      setFailed(workspace);
    }
  };
  return <>
    <button type="button" role="link" className="message-path" title={t("home.clickToOpenRightClickToRevealInFolder")}
      onClick={event => { event.stopPropagation(); void open("OPEN"); }}
      onContextMenu={event => { event.preventDefault(); event.stopPropagation(); void open("REVEAL"); }}>
      {path}
    </button>
    {failed === workspace && <small role="alert" className="file-warning">{t("desk.fileUnavailable")}</small>}
  </>;
}
